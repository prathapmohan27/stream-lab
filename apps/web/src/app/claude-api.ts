import {
  HttpClient,
  HttpErrorResponse,
  HttpEventType,
} from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { Observable, firstValueFrom } from 'rxjs';
import { ToolSchema } from './tool-functions';

/** One turn of the conversation, as the backend stores it. */
export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

/** A block of Claude's reply. With tools there can be several per message. */
export type ContentBlock =
  | { type: 'text'; text: string }
  | {
      type: 'tool_use';
      /** Tracks this call: the tool's result is sent back under the same id. */
      id: string;
      name: string;
      input: Record<string, unknown>;
    }
  | {
      type: 'tool_result';
      /** The id of the tool_use block this answers. */
      tool_use_id: string;
      /** The tool's output, as a string. */
      content: string;
      /** True when the tool failed; content then holds the error message. */
      is_error: boolean;
    };

/** A message whose content may be a list of blocks, as the API takes it. */
export interface ApiMessage {
  role: 'user' | 'assistant';
  content: string | ContentBlock[];
}

/** Claude's whole reply from POST /claude/messages. */
export interface MessageResponse {
  content: ContentBlock[];
  /** 'tool_use' when Claude stopped to wait for a tool's result. */
  stop_reason: string | null;
}

export interface Conversation {
  system?: string;
  messages: ChatMessage[];
}

/** How a streamed reply ended. */
export type StreamEnd =
  | 'complete' // the server finished the reply
  | 'stopped' // we aborted it (Stop button)
  | 'cut-off'; // the connection broke before the reply finished

/** An HTTP error the backend answered with before any text was streamed. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/**
 * Talks to the NestJS backend through Angular's HttpClient.
 * Streaming relies on HttpClient's fetch backend (the default in Angular 22;
 * see app.config.ts): it reports each chunk of the body as it arrives. The
 * XHR backend (withXhr()) can't do that as well.
 */
@Injectable({ providedIn: 'root' })
export class ClaudeApi {
  private readonly http = inject(HttpClient);

  /** POST /claude/conversations: the server keeps this conversation's history. */
  async startConversation(system?: string): Promise<string> {
    const body = await this.send(
      this.http.post<{ id: string }>(
        '/claude/conversations',
        system ? { system } : {},
      ),
    );
    return body.id;
  }

  /** GET /claude/conversations/:id: the history exactly as the server holds it. */
  getConversation(id: string): Promise<Conversation> {
    return this.send(this.http.get<Conversation>(`/claude/conversations/${id}`));
  }

  /** POST /claude/chat: stateless and not streamed; resolves with the whole reply. */
  async chat(
    messages: ChatMessage[],
    system?: string,
    stopSequences?: string[],
  ): Promise<string> {
    const body = await this.send(
      this.http.post<{ reply: string }>('/claude/chat', {
        messages,
        ...(system ? { system } : {}),
        ...(stopSequences?.length ? { stop_sequences: stopSequences } : {}),
      }),
    );
    return body.reply;
  }

  /** POST /claude/messages: stateless, with tools; resolves with every content block. */
  createMessage(
    messages: ApiMessage[],
    tools: ToolSchema[],
    system?: string,
  ): Promise<MessageResponse> {
    return this.send(
      this.http.post<MessageResponse>('/claude/messages', {
        messages,
        tools,
        ...(system ? { system } : {}),
      }),
    );
  }

  /** Sends one message to a server-side conversation and streams the reply. */
  streamMessage(
    id: string,
    text: string,
    onChunk: (text: string) => void,
    signal: AbortSignal,
  ): Promise<StreamEnd> {
    return this.stream(
      `/claude/conversations/${id}/messages/stream`,
      { text },
      onChunk,
      signal,
    );
  }

  /** Stateless: we send the whole history (and system prompt) ourselves. */
  streamStateless(
    messages: ChatMessage[],
    system: string | undefined,
    onChunk: (text: string) => void,
    signal: AbortSignal,
    stopSequences?: string[],
  ): Promise<StreamEnd> {
    return this.stream(
      '/claude/chat/stream',
      {
        messages,
        ...(system ? { system } : {}),
        ...(stopSequences?.length ? { stop_sequences: stopSequences } : {}),
      },
      onChunk,
      signal,
    );
  }

  /**
   * Streaming with HttpClient:
   * 1. `observe: 'events'` + `reportProgress: true` turn the request into a
   *    series of events instead of one final body.
   * 2. `ResponseHeader` arrives first, with the status code.
   * 3. Each `DownloadProgress` carries `partialText`: ALL the text received so
   *    far (Angular decodes the bytes with a streaming TextDecoder). The new
   *    chunk is the part after what we had already seen.
   * 4. `Response` comes last with the full body; anything past the last
   *    progress event (bytes the decoder held back) is sent as a final chunk.
   * Unsubscribing aborts the underlying fetch, which is how Stop works.
   */
  private stream(
    url: string,
    body: unknown,
    onChunk: (text: string) => void,
    signal: AbortSignal,
  ): Promise<StreamEnd> {
    return new Promise<StreamEnd>((resolve, reject) => {
      if (signal.aborted) {
        resolve('stopped');
        return;
      }

      let headersOk = false; // a 2xx status line has arrived
      let seen = 0; // characters of the body already passed to onChunk
      const emitFrom = (fullText: string) => {
        const text = fullText.slice(seen);
        seen = fullText.length;
        if (text) onChunk(text);
      };

      const onAbort = () => {
        subscription.unsubscribe(); // cancels the fetch
        resolve('stopped');
      };
      const done = () => signal.removeEventListener('abort', onAbort);

      const subscription = this.http
        .post(url, body, {
          responseType: 'text',
          observe: 'events',
          reportProgress: true,
        })
        .subscribe({
          next: (event) => {
            switch (event.type) {
              case HttpEventType.ResponseHeader:
                headersOk = event.ok;
                break;
              // An error body (400, 404, ...) also arrives as progress events:
              // only a 2xx body is reply text.
              case HttpEventType.DownloadProgress:
                if (headersOk && event.partialText !== undefined) {
                  emitFrom(event.partialText);
                }
                break;
              case HttpEventType.Response:
                emitFrom(event.body ?? '');
                break;
            }
          },
          error: (error: HttpErrorResponse) => {
            done();
            // Once text has started, the status code can't change any more,
            // so a failure on the server shows up as a broken connection.
            if (headersOk) resolve('cut-off');
            else reject(this.toApiError(error));
          },
          complete: () => {
            done();
            resolve('complete');
          },
        });

      signal.addEventListener('abort', onAbort, { once: true });
    });
  }

  /** Waits for a one-shot request and turns HTTP errors into ApiError. */
  private async send<T>(request: Observable<T>): Promise<T> {
    try {
      return await firstValueFrom(request);
    } catch (error) {
      throw error instanceof HttpErrorResponse ? this.toApiError(error) : error;
    }
  }

  /**
   * Nest's error body is { statusCode, message, error }. With
   * `responseType: 'text'` it arrives as a string, so parse it first.
   */
  private toApiError(error: HttpErrorResponse): ApiError {
    if (error.status === 0) {
      return new ApiError(0, `Could not reach the backend: ${error.message}`);
    }
    let body = error.error;
    if (typeof body === 'string') {
      try {
        body = JSON.parse(body);
      } catch {
        body = null;
      }
    }
    const message = Array.isArray(body?.message)
      ? body.message.join(', ')
      : (body?.message ?? error.message);
    return new ApiError(error.status, message);
  }
}
