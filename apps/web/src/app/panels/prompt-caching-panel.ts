import { Component, computed, inject, signal } from '@angular/core';
import { DecimalPipe, JsonPipe } from '@angular/common';
import { ApiMessage, CacheOptions, ClaudeApi, Usage } from '../claude-api';
import { DEFAULT_PRODUCTS, SUPPORT_TOOLS, supportHandbook } from '../support-handbook';

/** Claude Haiku 4.5 (the backend's model): the smallest prefix a breakpoint caches. */
const MIN_CACHEABLE_TOKENS = 4096;

/** A request can have at most this many breakpoints. */
const MAX_BREAKPOINTS = 4;

/** Questions to ask, in order: the first, then follow-ups about its answer. */
const QUESTIONS = [
  'Which pH meters do you have under $200, and are any out of stock?',
  'Which of those has the longest warranty?',
  "If I open it and don't like it, can I send it back? What would I get?",
  'How much is express shipping to Chicago, and when would it ship if I order at 3 p.m. on a Tuesday?',
];

/** Claude Haiku 4.5's prices, in dollars per million tokens. */
const PRICE = { input: 1, output: 5, write5m: 1.25, write1h: 2, read: 0.1 };

/** One request and what the cache did with it. */
interface Run {
  n: number;
  /** The breakpoints and settings it was sent with. */
  breakpoints: string;
  revision: number;
  products: number;
  /** Which user turn of the conversation this was, from 1. */
  turn: number;
  ttl: '5m' | '1h';
  ms: number;
  usage: Usage;
  answer: string;
}

/**
 * The course's three prompt caching lessons. "Prompt caching": Claude's work
 * on a prompt is thrown away after each reply unless it is cached.
 * "Rules of prompt caching": a breakpoint caches everything before it, across
 * messages too; it needs a message's long form; at most 4 per request; and a
 * prefix under the minimum caches nothing. "Prompt caching in action": a breakpoint
 * (`cache_control: { type: "ephemeral" }`) on the last tool caches the tool
 * definitions, and one on the system prompt, which must then be a list of
 * text blocks, caches the tools and the system prompt together. The first
 * request writes the cache; a request within 5 minutes with the same prefix
 * reads it, at a tenth of the input price.
 */
@Component({
  selector: 'lab-prompt-caching-panel',
  imports: [DecimalPipe, JsonPipe],
  template: `
    <h2>Prompt caching</h2>
    <p class="hint">
      Before Claude writes a reply, it does work on the prompt: it splits it into tokens, turns
      each into an embedding and adds context from the text around it. After the reply that work is
      thrown away, so a follow-up about the same long document does it all again. Each request makes
      Claude process the whole prompt again: the tool definitions, the system
      prompt and the messages, in that order. With a <code>cache_control</code> breakpoint, the API
      keeps its work on everything up to the breakpoint. The first request <em>writes</em> the cache
      (<code>cache_creation_input_tokens</code>, at 1.25× the input price). A request with the same
      prefix within 5 minutes <em>reads</em> it (<code>cache_read_input_tokens</code>, at 0.1×), and
      each read keeps the entry for 5 more minutes. A 1-hour entry costs 2× to write.
    </p>
    <p class="hint">
      As in the lesson, the backend puts a breakpoint on the <strong>last tool</strong> (on a copy) and
      turns the system prompt into <code>[&#123; type: "text", text, cache_control &#125;]</code>. The
      cache is a prefix match: change one character of the system prompt and its entry misses, while
      the tools before it are still cached, if there are enough of them. A prefix under
      {{ minTokens | number }} tokens (Claude Haiku 4.5's minimum) caches nothing, and no error says so.
    </p>
    <details>
      <summary class="hint">The rules of prompt caching</summary>
      <ul class="hint rules">
        <li>Nothing is cached until you add a breakpoint: <code>cache_control: &#123; type: "ephemeral" &#125;</code> on a block.</li>
        <li>A breakpoint caches everything before it, rendered in this order: tools, then the system prompt, then the messages.</li>
        <li>A later request reads the cache only if everything up to the breakpoint is identical. Adding "please" to an earlier message is enough to miss.</li>
        <li>A message's short form (<code>content: "Hi there!"</code>) has no field for <code>cache_control</code>. It needs the long form, a list of blocks: <code>[&#123; type: "text", text, cache_control &#125;]</code>.</li>
        <li>Breakpoints can go on the system prompt, tool definitions, and text, image, tool_use and tool_result blocks. A breakpoint on the last message caches the whole conversation before it, user and assistant turns alike.</li>
        <li>A request can have at most {{ maxBreakpoints }} breakpoints. This panel uses up to 3.</li>
        <li>The minimum ({{ minTokens | number }} tokens on Claude Haiku 4.5) is for everything before the breakpoint added up, not for each block. Under it, <code>cache_creation_input_tokens</code> and <code>cache_read_input_tokens</code> are both 0.</li>
        <li>Caching pays off only when the same content comes back often, within 5 minutes (or an hour): many questions about one document, or a conversation that keeps growing.</li>
      </ul>
    </details>

    <div class="row">
      <label>
        <input type="checkbox" [checked]="sendTools()" (change)="sendTools.set($any($event.target).checked)" [disabled]="busy()" />
        Send the {{ tools.length }} support tools
      </label>
      <label>
        <input type="checkbox" [checked]="cacheTools()" (change)="cacheTools.set($any($event.target).checked)"
               [disabled]="busy() || !sendTools()" />
        Breakpoint on the last tool
      </label>
      <label>
        <input type="checkbox" [checked]="cacheSystem()" (change)="cacheSystem.set($any($event.target).checked)" [disabled]="busy()" />
        Breakpoint on the system prompt
      </label>
      <label>
        <input type="checkbox" [checked]="cacheMessages()" (change)="cacheMessages.set($any($event.target).checked)" [disabled]="busy()" />
        Breakpoint on the last message
      </label>
      <span class="hint">{{ breakpointCount() }} of {{ maxBreakpoints }} breakpoints</span>
      <label>
        TTL
        <select [value]="ttl()" (change)="ttl.set($any($event.target).value)" [disabled]="busy()">
          <option value="5m">5 minutes</option>
          <option value="1h">1 hour</option>
        </select>
      </label>
    </div>
    <div class="row">
      <label>
        Catalog: {{ products() }} products
        <input type="range" min="10" max="300" step="10" [value]="products()"
               (input)="products.set(+$any($event.target).value)" [disabled]="busy()" />
      </label>
      <span class="hint">System prompt: {{ system().length | number }} characters, about {{ estimate() | number }} tokens</span>
      <button class="secondary" (click)="revision.set(revision() + 1)" [disabled]="busy()"
              title="Changes the catalog's revision number: one character of the system prompt">
        Change one character (revision {{ revision() }})
      </button>
    </div>
    <div class="row">
      <input class="question" [value]="question()" (input)="question.set($any($event.target).value)"
             (keydown.enter)="send()" />
      <button (click)="send()" [disabled]="busy() || !question().trim()">
        {{ history().length ? 'Send follow-up' : 'Send' }}
      </button>
      <button class="secondary" (click)="newConversation()" [disabled]="busy() || !history().length">New conversation</button>
      <button class="secondary" (click)="runs.set([])" [disabled]="busy() || !runs().length">Clear the log</button>
    </div>
    <p class="hint">
      @if (history().length) {
        Turn {{ turns() + 1 }}: each follow-up sends the whole conversation again. With the last-message
        breakpoint, the earlier turns are read from the cache and only the new ones are written.
      } @else {
        Send the same question twice to see a cache write, then a read. Follow-ups build a conversation.
      }
    </p>
    @if (busy()) { <p class="hint">Asking Claude…</p> }
    @if (error(); as e) { <div class="notice error">{{ e }}</div> }

    @if (runs().length) {
      <table>
        <thead>
          <tr>
            <th>#</th><th>Sent with</th><th>Input</th><th>Cache write</th><th>Cache read</th>
            <th>Output</th><th>Cost</th><th>Time</th><th>What happened</th>
          </tr>
        </thead>
        <tbody>
          @for (run of runs(); track run.n) {
            <tr>
              <td>{{ run.n }}</td>
              <td class="small">{{ run.breakpoints }}<br />turn {{ run.turn }}, {{ run.products }} products, rev. {{ run.revision }}</td>
              <td>{{ run.usage.input_tokens | number }}</td>
              <td [class.write]="written(run)">{{ (run.usage.cache_creation_input_tokens ?? 0) | number }}</td>
              <td [class.read]="read(run)">{{ (run.usage.cache_read_input_tokens ?? 0) | number }}</td>
              <td>{{ run.usage.output_tokens | number }}</td>
              <td title="Input, cache and output tokens at Claude Haiku 4.5's prices">\${{ cost(run) | number: '1.5-5' }}</td>
              <td>{{ run.ms | number }} ms</td>
              <td class="small">{{ verdict(run) }}</td>
            </tr>
          }
        </tbody>
      </table>
      @if (savings(); as s) {
        <p class="stats">
          Input so far: \${{ s.paid | number: '1.5-5' }}, against \${{ s.uncached | number: '1.5-5' }} with no
          caching ({{ s.percent | number: '1.0-0' }}% {{ s.percent >= 0 ? 'saved' : 'more' }}).
        </p>
      }
      <details>
        <summary class="hint">Claude's last answer</summary>
        <p class="answer">{{ runs()[runs().length - 1].answer }}</p>
      </details>
    }
    @if (history().length) {
      <details>
        <summary class="hint">The conversation so far ({{ history().length }} messages)</summary>
        @for (m of history(); track $index) {
          <p class="answer"><strong>{{ m.role }}:</strong> {{ m.content }}</p>
        }
      </details>
    }

    <details>
      <summary class="hint">The next request's tools, system and messages, as the backend sends them</summary>
      <pre>{{ preview() | json }}</pre>
    </details>
  `,
  styles: `
    .question { flex: 1; font: inherit; padding: 5px; }
    select { font: inherit; }
    input[type='range'] { vertical-align: middle; }
    table { width: 100%; border-collapse: collapse; font-size: 13px; margin-top: 8px; }
    th, td { text-align: right; padding: 4px 6px; border-bottom: 1px solid var(--border); vertical-align: top; }
    th:nth-child(2), td:nth-child(2), th:last-child, td:last-child { text-align: left; }
    .small { font-size: 12px; color: var(--muted); }
    td.write { background: #fef3c7; }
    td.read { background: #dcfce7; }
    .rules { margin: 4px 0 8px; padding-left: 20px; }
    .rules li { margin: 2px 0; }
    .stats { color: var(--muted); font-size: 12px; }
    .answer { white-space: pre-wrap; }
    pre { max-height: 300px; overflow: auto; font-size: 12px; background: var(--assistant-bg); padding: 8px; border-radius: 6px; }
  `,
})
export class PromptCachingPanel {
  private readonly api = inject(ClaudeApi);
  protected readonly tools = SUPPORT_TOOLS;
  protected readonly minTokens = MIN_CACHEABLE_TOKENS;
  protected readonly maxBreakpoints = MAX_BREAKPOINTS;
  protected readonly sendTools = signal(true);
  protected readonly cacheTools = signal(true);
  protected readonly cacheSystem = signal(true);
  protected readonly cacheMessages = signal(true);
  protected readonly ttl = signal<'5m' | '1h'>('5m');
  protected readonly products = signal(DEFAULT_PRODUCTS);
  protected readonly revision = signal(1);
  protected readonly question = signal(QUESTIONS[0]);
  /** The conversation so far: each follow-up sends it all again. */
  protected readonly history = signal<{ role: 'user' | 'assistant'; content: string }[]>([]);
  protected readonly turns = computed(() => this.history().filter((m) => m.role === 'user').length);
  protected readonly busy = signal(false);
  protected readonly error = signal('');
  protected readonly runs = signal<Run[]>([]);

  protected readonly system = computed(() => supportHandbook(this.products(), this.revision()));
  /** A rough count, about 4 characters a token in English; the reply's usage has the real one. */
  protected readonly estimate = computed(() => Math.round(this.system().length / 4));

  private readonly cache = computed<CacheOptions>(() => ({
    tools: this.sendTools() && this.cacheTools(),
    system: this.cacheSystem(),
    messages: this.cacheMessages(),
    ttl: this.ttl(),
  }));

  protected readonly breakpointCount = computed(
    () => [this.cache().tools, this.cache().system, this.cache().messages].filter(Boolean).length,
  );

  /** What the backend's withCacheBreakpoints makes of the tools and system prompt. */
  protected readonly preview = computed(() => {
    const cache = this.cache();
    const control = cache.ttl === '1h' ? { type: 'ephemeral', ttl: '1h' } : { type: 'ephemeral' };
    const tools = this.sendTools() ? this.tools.map((t) => ({ name: t.name, '…': '' })) : [];
    const last = tools.length - 1;
    const text = this.system().slice(0, 80) + '…';
    const messages = this.nextMessages(this.question().trim() || '…');
    const lastMessage = messages.length - 1;
    return {
      tools: tools.map((t, i) => (cache.tools && i === last ? { ...t, cache_control: control } : t)),
      system: cache.system ? [{ type: 'text', text, cache_control: control }] : text,
      // The short form, except the last message with a breakpoint, which needs the long form.
      messages: messages.map((m, i) =>
        cache.messages && i === lastMessage
          ? { role: m.role, content: [{ type: 'text', text: m.content, cache_control: control }] }
          : m,
      ),
    };
  });

  /** The input part of every run so far, against the same tokens all at the full input price. */
  protected readonly savings = computed(() => {
    let paid = 0;
    let uncached = 0;
    for (const run of this.runs()) {
      const { input, write, read } = this.tokens(run);
      paid += (input * PRICE.input + write * this.writePrice(run) + read * PRICE.read) / 1e6;
      uncached += ((input + write + read) * PRICE.input) / 1e6;
    }
    return uncached ? { paid, uncached, percent: (1 - paid / uncached) * 100 } : null;
  });

  protected newConversation(): void {
    this.history.set([]);
    this.question.set(QUESTIONS[0]);
  }

  protected written(run: Run): boolean {
    return this.tokens(run).write > 0;
  }

  protected read(run: Run): boolean {
    return this.tokens(run).read > 0;
  }

  protected cost(run: Run): number {
    const { input, write, read } = this.tokens(run);
    return (
      (input * PRICE.input +
        write * this.writePrice(run) +
        read * PRICE.read +
        run.usage.output_tokens * PRICE.output) /
      1e6
    );
  }

  /** What the cache did, in words. */
  protected verdict(run: Run): string {
    const { input, write, read } = this.tokens(run);
    if (run.breakpoints === 'no breakpoints') return 'No breakpoints: everything at the full price.';
    if (read && write) return 'Read the cached prefix, and wrote what came after it: the new turns, or what changed.';
    if (read) return 'Cache hit: the prefix was read from the cache.';
    if (write) return `Cache miss: the prefix was written, for ${run.ttl === '1h' ? 'an hour' : '5 minutes'}.`;
    if (input < MIN_CACHEABLE_TOKENS) {
      return `Nothing cached: the prompt is under the ${MIN_CACHEABLE_TOKENS.toLocaleString()}-token minimum.`;
    }
    return "Nothing cached: no breakpoint's prefix reaches the minimum.";
  }

  protected async send(): Promise<void> {
    const question = this.question().trim();
    if (!question || this.busy()) return;
    const cache = this.cache();
    const breakpoints =
      [cache.tools ? 'last tool' : '', cache.system ? 'system prompt' : '', cache.messages ? 'last message' : '']
        .filter(Boolean)
        .join(' + ') ||
      'no breakpoints';
    this.busy.set(true);
    this.error.set('');
    const messages = this.nextMessages(question);
    const turn = this.turns() + 1;
    const started = performance.now();
    try {
      const response = await this.api.createMessage(
        messages as ApiMessage[],
        this.sendTools() ? this.tools : [],
        this.system(),
        {},
        cache,
      );
      const text = response.content
        .flatMap((block) => (block.type === 'text' ? [block.text] : []))
        .join('');
      const calls = response.content.flatMap((block) => (block.type === 'tool_use' ? [block.name] : []));
      const answer =
        text + (calls.length ? `\n\n(Claude asked to call ${calls.join(', ')}; this panel doesn't run tools.)` : '');
      const run: Run = {
        n: this.runs().length + 1,
        turn,
        breakpoints: `${breakpoints}${this.breakpointCount() ? `, ${cache.ttl}` : ''}`,
        revision: this.revision(),
        products: this.products(),
        ttl: cache.ttl ?? '5m',
        ms: Math.round(performance.now() - started),
        usage: response.usage ?? { input_tokens: 0, output_tokens: 0 },
        answer,
      };
      this.runs.update((runs) => [...runs, run]);
      // Only the text goes back into the history: a tool_use block would need its tool_result.
      this.history.set([...messages, { role: 'assistant', content: answer.trim() || '(no text)' }]);
      this.question.set(QUESTIONS[turn] ?? '');
    } catch (error) {
      this.error.set(error instanceof Error ? error.message : String(error));
    }
    this.busy.set(false);
  }

  /** The conversation so far, then the new question. */
  private nextMessages(question: string): { role: 'user' | 'assistant'; content: string }[] {
    return [...this.history(), { role: 'user', content: question }];
  }

  private tokens(run: Run): { input: number; write: number; read: number } {
    return {
      input: run.usage.input_tokens,
      write: run.usage.cache_creation_input_tokens ?? 0,
      read: run.usage.cache_read_input_tokens ?? 0,
    };
  }

  private writePrice(run: Run): number {
    return run.ttl === '1h' ? PRICE.write1h : PRICE.write5m;
  }
}
