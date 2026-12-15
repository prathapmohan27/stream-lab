import { Component, inject, signal } from '@angular/core';
import { DecimalPipe, JsonPipe } from '@angular/common';
import { ApiMessage, ClaudeApi, ContentBlock, ToolStreamError, ToolStreamEvent } from '../claude-api';
import { runConversation, textFromMessage } from '../tool-conversation';
import { articles, saveArticleSchema } from '../tool-functions';

interface Chunk {
  /** ms since the request started. */
  t: number;
  /** ms since the previous chunk of this block (or its start). */
  gap: number;
  text: string;
}

/** A content block of the reply being streamed, built up from its events. */
interface LiveBlock {
  index: number;
  kind: 'text' | 'tool_use';
  name?: string;
  /** The text so far, or the tool's raw input JSON so far. */
  text: string;
  /** The tool input so far, as the SDK parses it. */
  snapshot?: unknown;
  chunks: Chunk[];
  start: number;
  stop?: number;
}

/** One request of the loop: the reply as it streamed, then the tool results we sent. */
interface Round {
  blocks: LiveBlock[];
  stopReason?: string | null;
  results?: ContentBlock[];
}

const PROMPT =
  'Write a detailed abstract (about 300 words) for a made-up research paper on quantum ' +
  'neural networks, then save it with save_article, including a word count and a ' +
  'one-paragraph review.';

/**
 * Fine-grained tool calling: streams a reply whose tool input is long, with
 * and without eager_input_streaming, and shows when each chunk of the input
 * arrived.
 */
@Component({
  selector: 'lab-tool-streaming-panel',
  imports: [DecimalPipe, JsonPipe],
  template: `
    <h2>Fine-grained tool calling</h2>
    <p class="hint">
      Streaming a reply also streams the tool's input: <code>input_json_delta</code> events,
      each with a <code>partial_json</code> chunk. The SDK joins the chunks and parses them as
      they come, so every event also has a <code>snapshot</code> of the input so far.
    </p>
    <p class="hint">
      By default the API <strong>buffers</strong> the input: it holds each top-level argument
      until it's complete and checks it against the schema, then sends its chunks at once. You
      get a pause, then a burst, per argument (here <code>abstract</code>, then
      <code>meta</code>). With <code>eager_input_streaming: true</code> on the tool, chunks are
      sent as Claude writes them, so <code>meta.word_count</code> can show up before
      <code>meta</code> is finished. The cost: nothing checks the JSON any more. Claude may send
      input that isn't valid JSON (like <code>"word_count": undefined</code>); the SDK then
      throws, and the tool must not run. Every argument is still checked before the tool runs.
    </p>
    <p class="hint">
      With this app's model (Claude Haiku 4.5) the nested <code>meta</code> object shows both
      sides: buffered, the API often sends <code>meta</code> as a string, which
      <code>save_article</code> rejects with an error Claude reads and then retries; eager, it
      often isn't valid JSON at all.
    </p>
    <p class="hint">
      The default is fine for most apps. Use eager streaming when you want to show progress or
      start on the input early, and can handle bad JSON.
    </p>

    <div class="row">
      <label><input type="checkbox" [checked]="eager()" (change)="eager.set($any($event.target).checked)"
                    [disabled]="running()" /> <code>eager_input_streaming: true</code></label>
    </div>
    <div class="row">
      <textarea rows="3" [value]="prompt()" (input)="prompt.set($any($event.target).value)"></textarea>
    </div>
    <div class="row">
      <button (click)="run()" [disabled]="running() || !prompt().trim()">Run conversation (streamed)</button>
      @if (running()) {
        <button class="secondary" (click)="stop()">Stop</button>
      }
    </div>

    @if (error(); as e) {
      <div class="notice error">
        @if (e.invalidJson) {
          <strong>Claude's tool input wasn't valid JSON</strong>, so the tool did not run.
          Retry, or turn off eager streaming.<br />
        }
        <code>{{ e.message }}</code>
      </div>
    }

    @for (round of rounds(); track $index; let r = $index) {
      <h3>Request {{ r + 1 }} <span class="hint">({{ ranEager() ? 'eager' : 'buffered' }})</span></h3>
      @for (block of round.blocks; track block.index) {
        <div class="block">
          <span class="badge">{{ block.kind }}</span>
          @if (block.kind === 'text') {
            <span class="text">{{ block.text }}</span>
          } @else {
            <div class="tool">
              <code>{{ block.name }}</code>
              <div class="stats">
                {{ block.chunks.length }} chunks ·
                first after {{ firstGap(block) | number: '1.0-0' }} ms ·
                longest pause {{ longestGap(block) | number: '1.0-0' }} ms
                @if (block.stop !== undefined) { · done at {{ block.stop | number: '1.0-0' }} ms }
              </div>
              <div class="strip" title="When each chunk arrived, from the block's start to its end">
                @for (chunk of block.chunks; track $index) {
                  <span class="tick" [style.left.%]="position(block, chunk)"></span>
                }
              </div>
              <details>
                <summary>Raw <code>partial_json</code> so far ({{ block.text.length }} chars)</summary>
                <pre>{{ block.text }}</pre>
              </details>
              <details open>
                <summary><code>snapshot</code></summary>
                <pre>{{ block.snapshot | json }}</pre>
              </details>
              <details>
                <summary>Chunks</summary>
                <table class="chunks">
                  <tr><th>t (ms)</th><th>+gap</th><th>partial_json</th></tr>
                  @for (chunk of block.chunks; track $index) {
                    <tr><td>{{ chunk.t }}</td><td>{{ chunk.gap }}</td><td><code>{{ chunk.text }}</code></td></tr>
                  }
                </table>
              </details>
            </div>
          }
        </div>
      }
      @if (round.stopReason) {
        <p><code>stop_reason</code>: <code>{{ round.stopReason }}</code></p>
      }
      @for (result of round.results ?? []; track $index) {
        <div class="notice" [class.error]="$any(result).is_error" [class.info]="!$any(result).is_error">
          <code>tool_result</code>: {{ $any(result).content }}
        </div>
      }
    }

    @if (finalText()) {
      <div class="notice info"><strong>Final answer:</strong> {{ finalText() }}</div>
    }

    @if (articles().length) {
      <h3>Articles saved by <code>save_article</code></h3>
      @for (article of articles(); track $index) {
        <details>
          <summary>{{ article.meta.word_count }} words, saved {{ article.savedAt.toLocaleTimeString() }}</summary>
          <p class="text">{{ article.abstract }}</p>
          <p class="hint text"><strong>Review:</strong> {{ article.meta.review }}</p>
        </details>
      }
    }
  `,
  styles: `
    textarea { flex: 1; font: inherit; }
    .block { border: 1px solid var(--border); border-radius: 6px; padding: 6px 8px; margin: 6px 0; display: flex; gap: 8px; align-items: flex-start; }
    .tool { flex: 1; min-width: 0; }
    .text { white-space: pre-wrap; }
    .stats { color: var(--muted); font-size: 12px; margin: 4px 0; }
    .strip { position: relative; height: 14px; background: var(--assistant-bg); border-radius: 4px; margin: 4px 0; }
    .tick { position: absolute; top: 2px; width: 2px; height: 10px; background: var(--accent); }
    pre { max-height: 240px; overflow: auto; font-size: 12px; background: var(--assistant-bg); padding: 8px; border-radius: 6px; white-space: pre-wrap; }
    .chunks { font-size: 12px; border-collapse: collapse; }
    .chunks th, .chunks td { text-align: left; padding: 1px 8px 1px 0; vertical-align: top; }
  `,
})
export class ToolStreamingPanel {
  private readonly api = inject(ClaudeApi);
  protected readonly articles = articles;
  protected readonly eager = signal(false);
  /** What the last run used, so its results stay labelled if the box changes. */
  protected readonly ranEager = signal(false);
  protected readonly prompt = signal(PROMPT);
  protected readonly running = signal(false);
  protected readonly rounds = signal<Round[]>([]);
  protected readonly finalText = signal('');
  protected readonly error = signal<{ message: string; invalidJson: boolean } | null>(null);
  private controller?: AbortController;

  protected async run(): Promise<void> {
    const text = this.prompt().trim();
    if (!text || this.running()) return;
    const eager = this.eager();
    const tools = [saveArticleSchema];
    this.controller = new AbortController();
    const signal = this.controller.signal;
    this.ranEager.set(eager);
    this.rounds.set([]);
    this.finalText.set('');
    this.error.set(null);
    this.running.set(true);
    try {
      const { response } = await runConversation(
        this.api,
        [{ role: 'user', content: text }],
        tools,
        (history) => this.attachResults(history),
        (history) => {
          this.rounds.update((rounds) => [...rounds, { blocks: [] }]);
          return this.api.streamToolMessage(history, tools, eager, (e) => this.apply(e), signal);
        },
      );
      this.finalText.set(textFromMessage(response.content));
    } catch (error) {
      this.error.set({
        message: error instanceof Error ? error.message : String(error),
        invalidJson: error instanceof ToolStreamError && error.invalidJson,
      });
    }
    this.running.set(false);
  }

  protected stop(): void {
    this.controller?.abort();
  }

  /** Folds one stream event into the last round's blocks. */
  private apply(event: ToolStreamEvent): void {
    this.updateRound((round) => {
      switch (event.type) {
        case 'block_start':
          // This panel doesn't turn on thinking, so its replies have no thinking blocks.
          if (event.block !== 'text' && event.block !== 'tool_use') return round;
          return {
            ...round,
            blocks: [
              ...round.blocks,
              {
                index: event.index,
                kind: event.block,
                name: event.block === 'tool_use' ? event.name : undefined,
                text: '',
                chunks: [],
                start: event.t,
              },
            ],
          };
        case 'text':
        case 'input_json': {
          const piece = event.type === 'text' ? event.text : event.partial_json;
          return this.updateBlock(round, event.index, (block) => {
            const last = lastChunk(block)?.t ?? block.start;
            return {
              ...block,
              text: block.text + piece,
              // No snapshot means the SDK couldn't parse the input so far (not
              // valid JSON): keep the last one it could.
              snapshot:
                event.type === 'input_json' && event.snapshot !== undefined
                  ? event.snapshot
                  : block.snapshot,
              chunks: [...block.chunks, { t: event.t, gap: event.t - last, text: piece }],
            };
          });
        }
        case 'block_stop':
          return this.updateBlock(round, event.index, (block) => ({ ...block, stop: event.t }));
        case 'done':
          return { ...round, stopReason: event.stop_reason };
        default:
          return round;
      }
    });
  }

  /** The loop added our tool results to the history: show them under their round. */
  private attachResults(history: ApiMessage[]): void {
    const last = history[history.length - 1];
    if (last?.role === 'user' && Array.isArray(last.content)) {
      const results = last.content;
      this.updateRound((round) => ({ ...round, results }));
    }
  }

  private updateRound(change: (round: Round) => Round): void {
    this.rounds.update((rounds) =>
      rounds.length ? [...rounds.slice(0, -1), change(rounds[rounds.length - 1])] : rounds,
    );
  }

  private updateBlock(round: Round, index: number, change: (block: LiveBlock) => LiveBlock): Round {
    return {
      ...round,
      blocks: round.blocks.map((block) => (block.index === index ? change(block) : block)),
    };
  }

  protected firstGap(block: LiveBlock): number {
    return block.chunks.length ? block.chunks[0].t - block.start : 0;
  }

  protected longestGap(block: LiveBlock): number {
    return Math.max(0, ...block.chunks.slice(1).map((chunk) => chunk.gap));
  }

  /** Where a chunk sits on the block's timeline, from 0 to 100. */
  protected position(block: LiveBlock, chunk: Chunk): number {
    const end = block.stop ?? lastChunk(block)?.t ?? block.start;
    const span = end - block.start;
    return span > 0 ? ((chunk.t - block.start) / span) * 100 : 0;
  }
}

function lastChunk(block: LiveBlock): Chunk | undefined {
  return block.chunks[block.chunks.length - 1];
}
