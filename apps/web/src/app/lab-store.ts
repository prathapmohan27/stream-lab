import { Injectable, computed, inject, signal } from '@angular/core';
import { ApiError, ChatMessage, ClaudeApi, Conversation, StreamEnd } from './claude-api';

/** One network chunk, as the browser received it. */
export interface ChunkEvent {
  index: number;
  /** Milliseconds since Send was pressed. */
  atMs: number;
  text: string;
  /** Size in UTF-8 bytes (what actually travelled over the wire). */
  bytes: number;
}

export interface Notice {
  kind: 'info' | 'warn' | 'error';
  text: string;
}

const encoder = new TextEncoder();
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * The app's shared state, as signals. The panels read from it; the chat and
 * system prompt panels call its methods.
 */
@Injectable({ providedIn: 'root' })
export class LabStore {
  private readonly api = inject(ClaudeApi);
  private abort?: AbortController;

  // --- System prompt panel ---
  readonly systemPrompt = signal(
    'You are a patient teacher. Answer in at most three short sentences.',
  );
  readonly useSystemPrompt = signal(true);

  // --- Conversation (held by the server) ---
  readonly conversationId = signal<string | null>(null);
  /** Last answer of GET /claude/conversations/:id. */
  readonly serverConversation = signal<Conversation | null>(null);
  readonly history = computed(() => this.serverConversation()?.messages ?? []);

  // --- The turn in progress ---
  readonly draft = signal('');
  /** The user text of the turn being streamed (not yet in the server history). */
  readonly pendingText = signal<string | null>(null);
  readonly liveReply = signal('');
  readonly streaming = signal(false);
  readonly notice = signal<Notice | null>(null);

  // --- Stream timeline ---
  readonly chunks = signal<ChunkEvent[]>([]);
  readonly firstChunkMs = signal<number | null>(null);
  readonly totalMs = signal<number | null>(null);
  readonly streamEnd = signal<StreamEnd | 'error' | null>(null);

  /** The last complete reply: the "How it works" panel replays it. */
  readonly lastReply = signal('');

  /** Starts a new server-side conversation with the current system prompt choice. */
  async startConversation(): Promise<void> {
    const system = this.useSystemPrompt() ? this.systemPrompt().trim() : '';
    try {
      const id = await this.api.startConversation(system || undefined);
      this.conversationId.set(id);
      this.liveReply.set('');
      this.chunks.set([]);
      this.firstChunkMs.set(null);
      this.totalMs.set(null);
      this.streamEnd.set(null);
      await this.refresh();
      this.notice.set({
        kind: 'info',
        text: system
          ? 'New conversation started with your system prompt.'
          : 'New conversation started without a system prompt.',
      });
    } catch (error) {
      this.showError(error);
    }
  }

  /** Re-reads the history from the server (the source of truth). */
  async refresh(): Promise<void> {
    const id = this.conversationId();
    if (!id) return;
    try {
      this.serverConversation.set(await this.api.getConversation(id));
    } catch (error) {
      this.showError(error);
    }
  }

  async send(): Promise<void> {
    const text = this.draft().trim();
    if (this.streaming()) return;
    if (!this.conversationId()) await this.startConversation();
    const id = this.conversationId();
    if (!id) return;

    this.draft.set('');
    this.pendingText.set(text);
    this.liveReply.set('');
    this.chunks.set([]);
    this.firstChunkMs.set(null);
    this.totalMs.set(null);
    this.streamEnd.set(null);
    this.notice.set(null);
    this.streaming.set(true);
    this.abort = new AbortController();

    const start = performance.now();
    let end: StreamEnd | 'error';
    try {
      end = await this.api.streamMessage(
        id,
        text,
        (chunk) => {
          const atMs = Math.round(performance.now() - start);
          if (this.firstChunkMs() === null) this.firstChunkMs.set(atMs);
          this.chunks.update((list) => [
            ...list,
            { index: list.length + 1, atMs, text: chunk, bytes: encoder.encode(chunk).length },
          ]);
          this.liveReply.update((reply) => reply + chunk);
        },
        this.abort.signal,
      );
    } catch (error) {
      end = 'error';
      this.showError(error);
      // An empty text gets a 400 from the backend: put it back so it can be fixed.
      this.draft.set(text);
    }
    this.totalMs.set(Math.round(performance.now() - start));
    this.streamEnd.set(end);

    if (end === 'stopped' || end === 'cut-off') {
      // The backend notices the broken connection a moment later and then drops
      // the unfinished turn, so wait a little before asking for the history.
      await sleep(400);
    }
    await this.refresh();
    this.pendingText.set(null);
    this.streaming.set(false);

    if (end === 'complete') {
      this.lastReply.set(this.liveReply());
    } else if (end === 'stopped') {
      this.notice.set({
        kind: 'warn',
        text:
          'You stopped the stream. The backend cancelled the call to Claude and dropped ' +
          'your unfinished turn: the history (fetched again just now) no longer has it.',
      });
    } else if (end === 'cut-off') {
      this.notice.set({
        kind: 'warn',
        text:
          'The stream was cut off before the reply finished (the server failed partway). ' +
          'The backend did not save this turn: compare the history below.',
      });
    }
  }

  stop(): void {
    this.abort?.abort();
  }

  showError(error: unknown): void {
    if (error instanceof ApiError) {
      const hint =
        error.status === 404
          ? ' The server forgot this conversation (it keeps them in memory, so a restart clears them). Start a new one.'
          : error.status === 400
            ? ' The backend rejected the request body.'
            : '';
      if (error.status === 404) this.conversationId.set(null);
      this.notice.set({
        kind: 'error',
        text: `${error.status ? `HTTP ${error.status}: ` : ''}${error.message}.${hint}`,
      });
    } else {
      this.notice.set({ kind: 'error', text: String(error) });
    }
  }
}

export type { ChatMessage };
