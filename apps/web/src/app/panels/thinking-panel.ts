import { Component, computed, inject, signal } from '@angular/core';
import { DecimalPipe } from '@angular/common';
import { ApiMessage, ClaudeApi, ToolStreamEvent, Usage } from '../claude-api';

/** The smallest budget the API takes, and the largest the backend allows. */
const MIN_BUDGET = 1024;
const MAX_BUDGET = 16000;

/**
 * Sent as a prompt, this makes the API answer with a redacted_thinking block,
 * so an app can check that it handles one (the lesson's "Testing redacted
 * responses").
 */
const REDACTED_TRIGGER =
  'ANTHROPIC_MAGIC_STRING_TRIGGER_REDACTED_THINKING_46C9A13E193C177646C7398A98432ECCCE4C1253D5E2D82641AC0E52CC2876CB';

/** A content block of the reply being streamed, built up from its events. */
interface LiveBlock {
  index: number;
  kind: 'thinking' | 'redacted_thinking' | 'text' | 'tool_use';
  /** The thinking or the answer so far. */
  text: string;
  signature?: string;
  /** Redacted thinking's encrypted content (of the first block, when merged). */
  data?: string;
  /**
   * Redacted thinking often comes as many blocks in a row: they are shown as
   * one, with how many there were and their total size.
   */
  count?: number;
  dataChars?: number;
  /** ms since the request started. */
  start: number;
  stop?: number;
}

/** One question and Claude's reply, with the settings it was asked with. */
interface Turn {
  prompt: string;
  /** The thinking budget, or null with thinking off. */
  budget: number | null;
  blocks: LiveBlock[];
  /** ms from the request to the end of the reply. */
  total?: number;
  usage?: Usage;
  stopReason?: string | null;
  error?: string;
}

/**
 * The course's "Extended thinking" lesson: turns thinking on with a token
 * budget and shows the reply's thinking block (with its signature) before the
 * text block, how much longer and costlier the reply gets, and redacted
 * thinking.
 */
@Component({
  selector: 'lab-thinking-panel',
  imports: [DecimalPipe],
  template: `
    <h2>Extended thinking</h2>
    <p class="hint">
      Extended thinking gives Claude scratch paper: it reasons first, and you can read that
      reasoning. The reply then holds a <code>thinking</code> block before the
      <code>text</code> block. The request adds
      <code>thinking: &#123; type: "enabled", budget_tokens &#125;</code>. The budget is at least
      1,024 tokens, and <code>max_tokens</code> must be larger, since thinking counts toward it. As in the
      course, the backend sets <code>max_tokens</code> to the budget plus 1,000. This streamed
      endpoint also keeps a floor of 4,000.
    </p>
    <p class="hint">
      The trade-off is cost and latency: thinking tokens are billed as output, and the answer starts
      later. Turn thinking on only when your prompt evals show that a well-tuned prompt still isn't
      accurate enough. Ask the same thing with it on and off and compare the numbers under each reply.
    </p>
    <p class="hint">
      This is the form this app's model, Claude Haiku 4.5, takes. Claude 4.7 and later reject
      <code>budget_tokens</code> with a 400 error. They use <code>&#123; type: "adaptive" &#125;</code>
      and set depth with <code>output_config.effort</code> instead.
    </p>

    <div class="row">
      <label>
        <input type="checkbox" [checked]="thinkingOn()" (change)="thinkingOn.set($any($event.target).checked)"
               [disabled]="running()" />
        Extended thinking
      </label>
      <label [class.off]="!thinkingOn()">
        <code>budget_tokens</code>
        <input type="number" [min]="minBudget" [max]="maxBudget" step="512" [value]="budget()"
               (change)="setBudget($any($event.target).value)" [disabled]="running() || !thinkingOn()" />
      </label>
      <span class="hint" [class.off]="!thinkingOn()">
        → <code>max_tokens</code> {{ maxTokens() | number }}
      </span>
    </div>
    <div class="row">
      <textarea rows="3" [value]="prompt()" (input)="prompt.set($any($event.target).value)"
                (keydown.control.enter)="send()" (keydown.meta.enter)="send()"></textarea>
    </div>
    <div class="row">
      <button (click)="send()" [disabled]="running() || !prompt().trim()">
        {{ turns().length ? 'Send follow-up' : 'Send' }}
      </button>
      @if (running()) {
        <button class="secondary" (click)="stop()">Stop</button>
      }
      <button class="secondary" (click)="useRedactedTrigger()" [disabled]="running()"
              title="Fill in the test string that makes the API return redacted thinking">
        Test redacted thinking
      </button>
      <span class="spacer"></span>
      @if (turns().length) {
        <button class="link" (click)="reset()" [disabled]="running()">New conversation</button>
      }
    </div>

    @for (turn of turns(); track $index) {
      <div class="turn">
        <div class="user">{{ short(turn.prompt) }}</div>
        <div class="settings hint">
          @if (turn.budget !== null) {
            thinking on, <code>budget_tokens: {{ turn.budget | number }}</code>
          } @else {
            thinking off
          }
        </div>

        @for (block of turn.blocks; track block.index) {
          @switch (block.kind) {
            @case ('thinking') {
              <details class="block thinking" [open]="!block.stop || turn.blocks.length === 1">
                <summary>
                  <span class="badge">thinking</span>
                  {{ block.stop !== undefined ? 'took ' + ((block.stop - block.start) / 1000 | number: '1.1-1') + ' s' : 'thinking…' }}
                </summary>
                <div class="text">{{ block.text }}</div>
                @if (block.signature) {
                  <div class="signature" title="Lets the API check that the thinking wasn't changed. Send it back as is.">
                    <code>signature</code>: <code>{{ block.signature.slice(0, 48) }}…</code>
                    ({{ block.signature.length | number }} chars)
                  </div>
                }
              </details>
            }
            @case ('redacted_thinking') {
              <div class="block redacted">
                <span class="badge">redacted_thinking</span>
                @if ((block.count ?? 1) > 1) { × {{ block.count }} }
                The safety systems flagged this reasoning, so it arrives encrypted, with no text.
                It stays in the history so later turns keep the context.
                <div class="signature"><code>data</code>: <code>{{ block.data?.slice(0, 48) }}…</code>
                  ({{ block.dataChars | number }} chars in all)</div>
              </div>
            }
            @case ('text') {
              <div class="block answer">
                <span class="badge">text</span>
                <div class="text">{{ block.text }}</div>
              </div>
            }
          }
        }

        @if (turn.error) {
          <div class="notice error"><code>{{ turn.error }}</code></div>
        }
        @if (turn.total !== undefined) {
          <div class="stats">
            {{ turn.total / 1000 | number: '1.1-1' }} s total
            @if (firstText(turn); as t) { · answer started at {{ t / 1000 | number: '1.1-1' }} s }
            @if (turn.usage; as u) {
              · {{ u.input_tokens | number }} in / {{ u.output_tokens | number }} out tokens
              @if (u.thinking_tokens) { ({{ u.thinking_tokens | number }} thinking) }
            }
            @if (turn.stopReason && turn.stopReason !== 'end_turn') {
              · <code>stop_reason: {{ turn.stopReason }}</code>
            }
          </div>
        }
      </div>
    }

    @if (turns().length > 1) {
      <p class="hint">
        Follow-ups send the whole history back, thinking blocks included and unchanged; an
        edited <code>thinking</code> no longer matches its <code>signature</code>. Claude Haiku 4.5
        doesn't keep earlier turns' thinking in context: the API strips it and doesn't bill it.
      </p>
    }
  `,
  styles: `
    textarea { flex: 1; font: inherit; }
    input[type='number'] { width: 80px; font: inherit; }
    .off { opacity: 0.4; }
    .turn { border-top: 1px solid var(--border); margin-top: 10px; padding-top: 8px; }
    .user { background: var(--user-bg); padding: 6px 10px; border-radius: 6px; white-space: pre-wrap; word-break: break-all; }
    .settings { margin: 4px 0; }
    .block { border: 1px solid var(--border); border-radius: 6px; padding: 6px 8px; margin: 6px 0; }
    .thinking { background: var(--assistant-bg); }
    .thinking summary { cursor: pointer; }
    .thinking .text { color: var(--muted); margin-top: 6px; }
    .redacted { background: var(--warn-bg); border-color: var(--warn); }
    .text { white-space: pre-wrap; }
    .signature { font-size: 12px; color: var(--muted); margin-top: 6px; word-break: break-all; }
    .stats { color: var(--muted); font-size: 12px; }
  `,
})
export class ThinkingPanel {
  private readonly api = inject(ClaudeApi);
  protected readonly minBudget = MIN_BUDGET;
  protected readonly maxBudget = MAX_BUDGET;
  protected readonly thinkingOn = signal(true);
  protected readonly budget = signal(MIN_BUDGET);
  protected readonly prompt = signal('Write a short guide on recursion.');
  protected readonly running = signal(false);
  protected readonly turns = signal<Turn[]>([]);
  /** What we send: every turn so far, Claude's replies with all their blocks. */
  private history: ApiMessage[] = [];
  private controller?: AbortController;

  /** What the backend sends as max_tokens (see createMessageStream). */
  protected readonly maxTokens = computed(() =>
    this.thinkingOn() ? Math.max(4000, this.budget() + 1000) : 4000,
  );

  protected setBudget(value: string): void {
    const n = Math.round(Number(value));
    this.budget.set(Number.isFinite(n) ? Math.min(MAX_BUDGET, Math.max(MIN_BUDGET, n)) : MIN_BUDGET);
  }

  protected useRedactedTrigger(): void {
    this.thinkingOn.set(true);
    this.prompt.set(REDACTED_TRIGGER);
  }

  protected reset(): void {
    this.history = [];
    this.turns.set([]);
  }

  protected stop(): void {
    this.controller?.abort();
  }

  protected async send(): Promise<void> {
    const text = this.prompt().trim();
    if (!text || this.running()) return;
    const budget = this.thinkingOn() ? this.budget() : null;
    const messages: ApiMessage[] = [...this.history, { role: 'user', content: text }];
    this.controller = new AbortController();
    this.turns.update((turns) => [...turns, { prompt: text, budget, blocks: [] }]);
    this.running.set(true);
    try {
      const response = await this.api.streamToolMessage(
        messages,
        [],
        false,
        (event) => this.apply(event),
        this.controller.signal,
        budget !== null ? { budget_tokens: budget } : undefined,
      );
      // Claude's reply goes back exactly as it came: thinking, signature and all.
      this.history = [...messages, { role: 'assistant', content: response.content }];
      this.prompt.set('');
    } catch (error) {
      // The question stays out of the history, so the next one can be asked instead.
      this.updateTurn((turn) => ({ ...turn, error: error instanceof Error ? error.message : String(error) }));
    }
    this.running.set(false);
  }

  /** Folds one stream event into the current turn. */
  private apply(event: ToolStreamEvent): void {
    this.updateTurn((turn) => {
      switch (event.type) {
        case 'block_start': {
          const last = turn.blocks[turn.blocks.length - 1];
          if (event.block === 'redacted_thinking' && last?.kind === 'redacted_thinking') {
            return updateBlock(turn, last.index, (b) => ({
              ...b,
              count: (b.count ?? 1) + 1,
              dataChars: (b.dataChars ?? 0) + event.data.length,
            }));
          }
          return {
            ...turn,
            blocks: [
              ...turn.blocks,
              {
                index: event.index,
                kind: event.block,
                text: '',
                data: event.block === 'redacted_thinking' ? event.data : undefined,
                dataChars: event.block === 'redacted_thinking' ? event.data.length : undefined,
                start: event.t,
              },
            ],
          };
        }
        case 'text':
          return updateBlock(turn, event.index, (b) => ({ ...b, text: b.text + event.text }));
        case 'thinking':
          return updateBlock(turn, event.index, (b) => ({ ...b, text: b.text + event.thinking }));
        case 'signature':
          return updateBlock(turn, event.index, (b) => ({ ...b, signature: event.signature }));
        case 'block_stop':
          return updateBlock(turn, event.index, (b) => ({ ...b, stop: event.t }));
        case 'done':
          return { ...turn, total: event.t, usage: event.usage, stopReason: event.stop_reason };
        case 'error':
          return { ...turn, total: event.t };
        default:
          return turn;
      }
    });
  }

  private updateTurn(change: (turn: Turn) => Turn): void {
    this.turns.update((turns) =>
      turns.length ? [...turns.slice(0, -1), change(turns[turns.length - 1])] : turns,
    );
  }

  /** When the answer's text started, in ms. */
  protected firstText(turn: Turn): number | undefined {
    return turn.blocks.find((b) => b.kind === 'text')?.start;
  }

  /** The redacted-thinking trigger is long: show it shortened. */
  protected short(prompt: string): string {
    return prompt === REDACTED_TRIGGER ? 'ANTHROPIC_MAGIC_STRING_TRIGGER_REDACTED_THINKING_…' : prompt;
  }
}

function updateBlock(turn: Turn, index: number, change: (block: LiveBlock) => LiveBlock): Turn {
  return { ...turn, blocks: turn.blocks.map((b) => (b.index === index ? change(b) : b)) };
}
