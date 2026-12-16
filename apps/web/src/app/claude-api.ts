import {
  HttpClient,
  HttpErrorResponse,
  HttpEventType,
} from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { Observable, firstValueFrom } from 'rxjs';
import { DocumentBlock } from './documents';
import { ImageBlock, readAsDataUrl } from './images';
import { ToolSchema } from './tool-functions';

/** One turn of the conversation, as the backend stores it. */
export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

/** A block of Claude's reply. With tools there can be several per message. */
export type ContentBlock =
  | {
      type: 'text';
      text: string;
      /** With web search: the sources backing this text. */
      citations?: Citation[] | null;
    }
  /** An image in a user message, base64-encoded or as a URL. */
  | ImageBlock
  /** A PDF in a user message, base64-encoded or as a URL. */
  | DocumentBlock
  | {
      /** Claude's reasoning before it answers, with extended thinking on. */
      type: 'thinking';
      thinking: string;
      /** Proves Claude wrote this thinking: send the block back unchanged. */
      signature: string;
    }
  | {
      /** Thinking the safety systems flagged: encrypted, with no readable text. */
      type: 'redacted_thinking';
      data: string;
    }
  | {
      type: 'tool_use';
      /** Tracks this call: the tool's result is sent back under the same id. */
      id: string;
      name: string;
      input: Record<string, unknown>;
    }
  | {
      /** A tool Anthropic runs, like web search: `input` holds its query. */
      type: 'server_tool_use';
      id: string;
      name: string;
      input: Record<string, unknown>;
    }
  | {
      /** What a web search found, or why it failed. */
      type: 'web_search_tool_result';
      tool_use_id: string;
      content: WebSearchResult[] | { type: 'web_search_tool_result_error'; error_code: string };
    }
  /** A Files API file to copy into code execution's container. */
  | { type: 'container_upload'; file_id: string }
  | {
      /** What a shell command Claude ran in the container printed, or why it failed. */
      type: 'bash_code_execution_tool_result';
      tool_use_id: string;
      content: BashCodeExecutionResult | CodeExecutionError;
    }
  | {
      /** What Claude's file command (view, create, str_replace) in the container did. */
      type: 'text_editor_code_execution_tool_result';
      tool_use_id: string;
      content: TextEditorCodeExecutionResult | CodeExecutionError;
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

/** A shell command's result in code execution's container. */
export interface BashCodeExecutionResult {
  type: 'bash_code_execution_result';
  stdout: string;
  stderr: string;
  return_code: number;
  /** Files the command made, like a plot: download them by id with the Files API. */
  content: { type: 'bash_code_execution_output'; file_id: string }[];
}

/** A file command's result: a view has the file's content; a create or str_replace says what changed. */
export interface TextEditorCodeExecutionResult {
  type:
    | 'text_editor_code_execution_view_result'
    | 'text_editor_code_execution_create_result'
    | 'text_editor_code_execution_str_replace_result';
  content?: string;
  is_file_update?: boolean;
  lines?: string[] | null;
}

/** A code execution step that failed to run, like `execution_time_exceeded`. */
export interface CodeExecutionError {
  type: 'bash_code_execution_tool_result_error' | 'text_editor_code_execution_tool_result_error';
  error_code: string;
  error_message?: string | null;
}

/** A file stored with the Files API. */
export interface FileMetadata {
  id: string;
  filename: string;
  mime_type: string;
  size_bytes: number;
  created_at: string;
  /** Only files a tool made, like code execution's plots, can be downloaded. */
  downloadable?: boolean;
}

/** One page a web search found. */
export interface WebSearchResult {
  type: 'web_search_result';
  title: string;
  url: string;
  /** How old the page is, like "2 days ago", when known. */
  page_age: string | null;
  /** The page's content for Claude; it must be sent back as is. */
  encrypted_content: string;
}

/** A passage of a search result that backs a text block. */
export interface Citation {
  /** web_search_result_location, or for documents page_location or char_location. */
  type: string;
  url?: string;
  title?: string | null;
  cited_text?: string;
  /** Which document of the request, counted from 0. */
  document_index?: number;
  document_title?: string | null;
  /** A PDF's pages, from 1; the end is exclusive (page 4 alone is 4 to 5). */
  start_page_number?: number;
  end_page_number?: number;
  /** A plain-text document's characters, from 0; the end is exclusive. */
  start_char_index?: number;
  end_char_index?: number;
}

/** Tools Anthropic defines, which the backend adds by name. */
export interface BuiltInTools {
  /** The text editor, in the version the backend's model takes. */
  textEditor?: boolean;
  /** Web search with these options. */
  webSearch?: { max_uses?: number; allowed_domains?: string[] };
  /** Code execution; `container` reuses an earlier reply's container, to resume after a pause_turn. */
  codeExecution?: { container?: string };
}

/** How a text will be used: a question to search with, or a chunk to search in. */
export type EmbeddingInputType = 'query' | 'document' | null;

/** POST /embeddings: one embedding per text, in order. */
export interface EmbeddingsResult {
  embeddings: number[][];
  model: string;
  total_tokens: number;
}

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
  /** Sent by the streamed endpoint. */
  usage?: Usage;
  /** With code execution: the container it ran in. */
  container?: { id: string; expires_at: string };
}

/**
 * What a reply cost. `thinking_tokens` is the part of output_tokens spent
 * reasoning. With prompt caching, input_tokens counts only what came after
 * the last cache breakpoint; the rest was written to the cache
 * (cache_creation_input_tokens) or read from it (cache_read_input_tokens).
 */
export interface Usage {
  input_tokens: number;
  output_tokens: number;
  thinking_tokens?: number;
  cache_creation_input_tokens?: number;
  cache_read_input_tokens?: number;
}

/** Prompt caching: breakpoints on the last tool, the system prompt and the last message. */
export interface CacheOptions {
  tools?: boolean;
  system?: boolean;
  /** On the last block of the last message: caches the conversation so far. */
  messages?: boolean;
  /** How long an entry lives unused: 5 minutes (the default) or 1 hour. */
  ttl?: '5m' | '1h';
}

/** Extended thinking: Claude may spend up to budget_tokens (at least 1,024) reasoning. */
export interface ThinkingOptions {
  budget_tokens: number;
}

/**
 * One line of POST /claude/messages/stream. `t` is milliseconds since the
 * server started the request, so the timing isn't blurred by the network.
 */
export type ToolStreamEvent =
  | { type: 'block_start'; t: number; index: number; block: 'text' | 'thinking' }
  | { type: 'block_start'; t: number; index: number; block: 'tool_use'; id: string; name: string }
  /** Encrypted thinking arrives whole, in its start event. */
  | { type: 'block_start'; t: number; index: number; block: 'redacted_thinking'; data: string }
  | { type: 'text'; t: number; index: number; text: string }
  | { type: 'thinking'; t: number; index: number; thinking: string }
  /** The thinking block's signature, sent just before the block stops. */
  | { type: 'signature'; t: number; index: number; signature: string }
  | {
      type: 'input_json';
      t: number;
      index: number;
      /** The chunk of the tool's input JSON in this event. */
      partial_json: string;
      /** All the input so far, parsed by the SDK. */
      snapshot: unknown;
    }
  | { type: 'block_stop'; t: number; index: number }
  | ({ type: 'done'; t: number } & MessageResponse)
  | { type: 'error'; t: number; invalid_json: boolean; message: string };

/**
 * The stream failed after it started. `invalidJson` means Claude's tool input
 * wasn't valid JSON (possible with eager_input_streaming): the tool must not
 * run with it.
 */
export class ToolStreamError extends Error {
  constructor(
    message: string,
    readonly invalidJson: boolean,
  ) {
    super(message);
  }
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

  /**
   * POST /claude/messages: stateless, with tools; resolves with every content
   * block. `builtIn` adds tools Anthropic defines, like the text editor (the
   * server picks the version its model takes) and web search. `cache` puts
   * cache breakpoints on the last tool, the system prompt and the last message.
   */
  createMessage(
    messages: ApiMessage[],
    tools: ToolSchema[],
    system?: string,
    builtIn: BuiltInTools = {},
    cache?: CacheOptions,
  ): Promise<MessageResponse> {
    return this.send(
      this.http.post<MessageResponse>('/claude/messages', {
        messages,
        tools,
        ...(system ? { system } : {}),
        ...(builtIn.textEditor ? { text_editor: true } : {}),
        ...(builtIn.webSearch ? { web_search: builtIn.webSearch } : {}),
        ...(builtIn.codeExecution ? { code_execution: builtIn.codeExecution } : {}),
        ...(cache ? { cache } : {}),
      }),
    );
  }

  /**
   * POST /claude/messages/stream: createMessage, streamed. Calls `onEvent`
   * for each event as it arrives and resolves with the whole reply, like
   * createMessage. With `eager`, every tool gets eager_input_streaming;
   * `thinking` turns on extended thinking.
   * Rejects with ToolStreamError when the stream reports an error, and when
   * it is stopped or cut off before the reply is complete.
   */
  async streamToolMessage(
    messages: ApiMessage[],
    tools: ToolSchema[],
    eager: boolean,
    onEvent: (event: ToolStreamEvent) => void,
    signal: AbortSignal,
    thinking?: ThinkingOptions,
  ): Promise<MessageResponse> {
    let buffer = '';
    let response: MessageResponse | undefined;
    let failure: ToolStreamError | undefined;
    const handle = (line: string) => {
      if (!line.trim()) return;
      const event = JSON.parse(line) as ToolStreamEvent;
      if (event.type === 'done') {
        response = { content: event.content, stop_reason: event.stop_reason, usage: event.usage };
      } else if (event.type === 'error') {
        failure = new ToolStreamError(event.message, event.invalid_json);
      }
      onEvent(event);
    };
    // A chunk can end mid-line: keep the rest until its newline arrives.
    const end = await this.stream(
      '/claude/messages/stream',
      { messages, tools, eager, ...(thinking ? { thinking } : {}) },
      (text) => {
        buffer += text;
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';
        lines.forEach(handle);
      },
      signal,
    );
    handle(buffer);
    if (failure) throw failure;
    if (end === 'stopped') throw new ToolStreamError('Stopped', false);
    if (!response) throw new ToolStreamError('The stream ended before the reply was complete', false);
    return response;
  }

  /**
   * POST /claude/files: uploads a file with the Files API (through the
   * backend, which holds the key) and resolves with its metadata. The id is
   * what messages use in place of the file's bytes.
   */
  async uploadFile(file: File): Promise<FileMetadata> {
    const dataUrl = await readAsDataUrl(file);
    return this.send(
      this.http.post<FileMetadata>('/claude/files', {
        filename: file.name,
        media_type: file.type || 'application/octet-stream',
        data: dataUrl.slice(dataUrl.indexOf(',') + 1),
      }),
    );
  }

  /** GET /claude/files: the newest files first. */
  listFiles(): Promise<FileMetadata[]> {
    return this.send(this.http.get<FileMetadata[]>('/claude/files'));
  }

  /** GET /claude/files/:id */
  fileMetadata(id: string): Promise<FileMetadata> {
    return this.send(this.http.get<FileMetadata>(`/claude/files/${id}`));
  }

  /** DELETE /claude/files/:id */
  async deleteFile(id: string): Promise<void> {
    await this.send(this.http.delete<void>(`/claude/files/${id}`));
  }

  /** Where the browser can show or save a downloadable file. */
  fileContentUrl(id: string): string {
    return `/claude/files/${encodeURIComponent(id)}/content`;
  }

  /**
   * POST /embeddings: Voyage AI embeddings for each text (the backend holds
   * the key). The course embeds with voyage-3-large as a query by default.
   */
  embed(
    texts: string[],
    inputType: EmbeddingInputType = 'query',
    model?: string,
  ): Promise<EmbeddingsResult> {
    return this.send(
      this.http.post<EmbeddingsResult>('/embeddings', {
        texts,
        input_type: inputType,
        ...(model ? { model } : {}),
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
