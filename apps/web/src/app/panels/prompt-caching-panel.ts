import { Component, computed, inject, signal } from '@angular/core';
import { DecimalPipe, JsonPipe } from '@angular/common';
import { CacheOptions, ClaudeApi, Usage } from '../claude-api';
import { DEFAULT_PRODUCTS, SUPPORT_TOOLS, supportHandbook } from '../support-handbook';

/** Claude Haiku 4.5 (the backend's model): the smallest prefix a breakpoint caches. */
const MIN_CACHEABLE_TOKENS = 4096;

/** Claude Haiku 4.5's prices, in dollars per million tokens. */
const PRICE = { input: 1, output: 5, write5m: 1.25, write1h: 2, read: 0.1 };

/** One request and what the cache did with it. */
interface Run {
  n: number;
  /** The breakpoints and settings it was sent with. */
  breakpoints: string;
  revision: number;
  products: number;
  ttl: '5m' | '1h';
  ms: number;
  usage: Usage;
  answer: string;
}

/**
 * The course's "Prompt caching in action" lesson: a breakpoint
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
      Each request makes Claude process the whole prompt again: the tool definitions, the system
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
      <button (click)="send()" [disabled]="busy() || !question().trim()">Send</button>
      <button class="secondary" (click)="runs.set([])" [disabled]="busy() || !runs().length">Clear</button>
    </div>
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
              <td class="small">{{ run.breakpoints }}<br />{{ run.products }} products, rev. {{ run.revision }}</td>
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

    <details>
      <summary class="hint">The next request's tools and system, as the backend sends them</summary>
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
    .stats { color: var(--muted); font-size: 12px; }
    .answer { white-space: pre-wrap; }
    pre { max-height: 300px; overflow: auto; font-size: 12px; background: var(--assistant-bg); padding: 8px; border-radius: 6px; }
  `,
})
export class PromptCachingPanel {
  private readonly api = inject(ClaudeApi);
  protected readonly tools = SUPPORT_TOOLS;
  protected readonly minTokens = MIN_CACHEABLE_TOKENS;
  protected readonly sendTools = signal(true);
  protected readonly cacheTools = signal(true);
  protected readonly cacheSystem = signal(true);
  protected readonly ttl = signal<'5m' | '1h'>('5m');
  protected readonly products = signal(DEFAULT_PRODUCTS);
  protected readonly revision = signal(1);
  protected readonly question = signal('Which pH meters do you have under $200, and are any out of stock?');
  protected readonly busy = signal(false);
  protected readonly error = signal('');
  protected readonly runs = signal<Run[]>([]);

  protected readonly system = computed(() => supportHandbook(this.products(), this.revision()));
  /** A rough count, about 4 characters a token in English; the reply's usage has the real one. */
  protected readonly estimate = computed(() => Math.round(this.system().length / 4));

  private readonly cache = computed<CacheOptions>(() => ({
    tools: this.sendTools() && this.cacheTools(),
    system: this.cacheSystem(),
    ttl: this.ttl(),
  }));

  /** What the backend's withCacheBreakpoints makes of the tools and system prompt. */
  protected readonly preview = computed(() => {
    const cache = this.cache();
    const control = cache.ttl === '1h' ? { type: 'ephemeral', ttl: '1h' } : { type: 'ephemeral' };
    const tools = this.sendTools() ? this.tools.map((t) => ({ name: t.name, '…': '' })) : [];
    const last = tools.length - 1;
    const text = this.system().slice(0, 80) + '…';
    return {
      tools: tools.map((t, i) => (cache.tools && i === last ? { ...t, cache_control: control } : t)),
      system: cache.system ? [{ type: 'text', text, cache_control: control }] : text,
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
    if (read && write) return 'Read the cached prefix and wrote the part after it that changed.';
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
      [cache.tools ? 'last tool' : '', cache.system ? 'system prompt' : ''].filter(Boolean).join(' + ') ||
      'no breakpoints';
    this.busy.set(true);
    this.error.set('');
    const started = performance.now();
    try {
      const response = await this.api.createMessage(
        [{ role: 'user', content: question }],
        this.sendTools() ? this.tools : [],
        this.system(),
        {},
        cache,
      );
      const text = response.content
        .flatMap((block) => (block.type === 'text' ? [block.text] : []))
        .join('');
      const calls = response.content.flatMap((block) => (block.type === 'tool_use' ? [block.name] : []));
      const run: Run = {
        n: this.runs().length + 1,
        breakpoints: `${breakpoints}${cache.tools || cache.system ? `, ${cache.ttl}` : ''}`,
        revision: this.revision(),
        products: this.products(),
        ttl: cache.ttl ?? '5m',
        ms: Math.round(performance.now() - started),
        usage: response.usage ?? { input_tokens: 0, output_tokens: 0 },
        answer: text + (calls.length ? `\n\n(Claude asked to call ${calls.join(', ')}; this panel doesn't run tools.)` : ''),
      };
      this.runs.update((runs) => [...runs, run]);
    } catch (error) {
      this.error.set(error instanceof Error ? error.message : String(error));
    }
    this.busy.set(false);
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
