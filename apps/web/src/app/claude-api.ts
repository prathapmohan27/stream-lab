import { Injectable } from '@angular/core';

/** One turn of the conversation, as the backend stores it. */
export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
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
 * Talks to the NestJS backend. Everything goes through `fetch()`:
 * Angular's HttpClient hands over the body only once it is complete, but here
 * we want to see each chunk of the reply the moment it arrives.
 */
@Injectable({ providedIn: 'root' })
export class ClaudeApi {
  /** POST /claude/conversations: the server keeps this conversation's history. */
  async startConversation(system?: string): Promise<string> {
    const body = await this.json<{ id: string }>('/claude/conversations', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(system ? { system } : {}),
    });
    return body.id;
  }

  /** GET /claude/conversations/:id: the history exactly as the server holds it. */
  getConversation(id: string): Promise<Conversation> {
    return this.json<Conversation>(`/claude/conversations/${id}`);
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

  /** POST /claude/chat: stateless and not streamed; resolves with the whole reply. */
  async chat(messages: ChatMessage[], system?: string): Promise<string> {
    const body = await this.json<{ reply: string }>('/claude/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(system ? { messages, system } : { messages }),
    });
    return body.reply;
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
   * The heart of streaming in the browser:
   * 1. fetch() resolves as soon as the response *headers* arrive.
   * 2. response.body is a ReadableStream of bytes; each read() gives whatever
   *    bytes have arrived since the last read (one network "chunk").
   * 3. TextDecoder turns bytes into text. `stream: true` keeps a UTF-8
   *    character that was split across two chunks until its other half arrives.
   */
  private async stream(
    url: string,
    body: unknown,
    onChunk: (text: string) => void,
    signal: AbortSignal,
  ): Promise<StreamEnd> {
    let response: Response;
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal,
      });
    } catch (error) {
      if (signal.aborted) return 'stopped';
      throw new ApiError(0, `Could not reach the backend: ${String(error)}`);
    }

    // Errors (400, 404, ...) come back as normal JSON before any text is streamed.
    if (!response.ok || !response.body) {
      throw await this.toApiError(response);
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        const text = decoder.decode(value, { stream: true });
        if (text) onChunk(text);
      }
      const rest = decoder.decode(); // flush any bytes still held back
      if (rest) onChunk(rest);
      return 'complete';
    } catch {
      // Once text has started, the status code can't change any more, so a
      // failure on the server shows up here as a broken connection.
      return signal.aborted ? 'stopped' : 'cut-off';
    }
  }

  private async json<T>(url: string, init?: RequestInit): Promise<T> {
    let response: Response;
    try {
      response = await fetch(url, init);
    } catch (error) {
      throw new ApiError(0, `Could not reach the backend: ${String(error)}`);
    }
    if (!response.ok) throw await this.toApiError(response);
    return response.json() as Promise<T>;
  }

  /** Nest's error body is { statusCode, message, error }. */
  private async toApiError(response: Response): Promise<ApiError> {
    const body = await response.json().catch(() => null);
    const message = Array.isArray(body?.message)
      ? body.message.join(', ')
      : (body?.message ?? response.statusText);
    return new ApiError(response.status, message);
  }
}
