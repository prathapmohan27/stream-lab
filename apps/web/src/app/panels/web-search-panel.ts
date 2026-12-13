import { Component, computed, inject, signal } from '@angular/core';
import { JsonPipe } from '@angular/common';
import { ApiMessage, ClaudeApi, ContentBlock, WebSearchResult } from '../claude-api';
import { runConversation } from '../tool-conversation';

const EXAMPLES = [
  { prompt: 'What are the latest developments in quantum computing?', domains: '' },
  {
    prompt: 'What are the best exercises for building leg muscle strength, according to scientific research?',
    domains: 'nih.gov',
  },
];

/** A text block of the answer with the sources it cites. */
interface AnswerPart {
  text: string;
  citations: { url: string; domain: string; title: string; quote: string }[];
}

/**
 * The web search tool: Anthropic runs the searches, so we only add the tool
 * to the request and show what comes back, sources and citations included.
 */
@Component({
  selector: 'lab-web-search-panel',
  imports: [JsonPipe],
  template: `
    <h2>The web search tool</h2>
    <p class="hint">
      Claude can search the web for recent or specialised information. Unlike our own tools there
      is nothing to implement: Anthropic runs the searches. We add the tool to
      <code>tools</code> and Claude decides when a search would help; the reply shows the exact
      queries it ran, the pages it found, and citations quoting the text it relied on.
      <code>max_uses</code> caps the searches in one turn (one search returns several results);
      <code>allowed_domains</code> keeps them to sites you trust.
    </p>
    <p class="hint">
      This app's model, Claude Haiku 4.5, takes <code>web_search_20250305</code>; Claude 4.6 and
      later also take <code>web_search_20260318</code>, which filters results with code before
      reading them. An organization admin can turn web search off in the Claude Console.
    </p>

    <div class="row">
      <label>max_uses <input type="number" min="1" class="num" [value]="maxUses()"
             (input)="maxUses.set(+$any($event.target).value)" /></label>
      <label>allowed_domains <input class="domains" placeholder="any; or e.g. nih.gov, who.int"
             [value]="domains()" (input)="domains.set($any($event.target).value)" /></label>
    </div>
    <pre>{{ schema() | json }}</pre>

    <div class="row presets">
      @for (example of examples; track example.prompt) {
        <button class="secondary" (click)="prompt.set(example.prompt); domains.set(example.domains)">
          {{ example.prompt }}{{ example.domains ? ' (' + example.domains + ')' : '' }}
        </button>
      }
    </div>
    <div class="row">
      <textarea rows="2" [value]="prompt()" (input)="prompt.set($any($event.target).value)"></textarea>
      <button (click)="run()" [disabled]="running() || !prompt().trim()">Ask</button>
    </div>
    @if (running()) {
      <p class="hint">Claude is searching…</p>
    }
    @if (error()) {
      <div class="notice error">{{ error() }}</div>
    }

    @if (sources().length) {
      <h3>Sources</h3>
      <ol class="sources">
        @for (source of sources(); track source.url) {
          <li>
            <a [href]="source.url" target="_blank" rel="noopener">{{ source.title }}</a>
            <span class="hint">{{ domainOf(source.url) }}{{ source.page_age ? ' · ' + source.page_age : '' }}</span>
          </li>
        }
      </ol>
    }

    @if (queries().length) {
      <h3>Searches (<code>server_tool_use</code>)</h3>
      <ul>
        @for (query of queries(); track $index) {
          <li><code>{{ query }}</code></li>
        }
      </ul>
    }
    @for (failure of failures(); track $index) {
      <div class="notice error">Search failed: <code>{{ failure }}</code></div>
    }

    @if (answer().length) {
      <h3>Answer</h3>
      <div class="answer">
        @for (part of answer(); track $index) {
          <span class="text">{{ part.text }}</span>
          @for (citation of part.citations; track $index) {
            <details class="cite">
              <summary>{{ citation.domain }}</summary>
              <div class="quote">
                <a [href]="citation.url" target="_blank" rel="noopener">{{ citation.title }}</a>
                <blockquote>{{ citation.quote }}</blockquote>
              </div>
            </details>
          }
        }
      </div>
      <details>
        <summary>Raw reply blocks</summary>
        <pre>{{ blocks() | json }}</pre>
      </details>
    }
  `,
  styles: `
    textarea { flex: 1; font: inherit; }
    .num { width: 60px; }
    .domains { width: 260px; }
    .presets { flex-wrap: wrap; }
    .presets button { font-size: 12px; padding: 3px 8px; text-align: left; }
    .sources { padding-left: 20px; }
    .sources li { margin-bottom: 4px; }
    .sources .hint { margin-left: 6px; }
    .text { white-space: pre-wrap; }
    .cite { display: inline; }
    .cite summary { display: inline; cursor: pointer; font-size: 11px; padding: 0 6px; margin: 0 2px; border-radius: 8px; background: var(--assistant-bg); color: var(--accent); }
    .quote { border-left: 3px solid var(--accent); margin: 4px 0 8px; padding: 4px 8px; font-size: 13px; }
    blockquote { margin: 4px 0 0; color: var(--muted); }
    pre { max-height: 320px; overflow: auto; font-size: 12px; background: var(--assistant-bg); padding: 8px; border-radius: 6px; }
  `,
})
export class WebSearchPanel {
  private readonly api = inject(ClaudeApi);
  protected readonly examples = EXAMPLES;
  protected readonly maxUses = signal(5);
  protected readonly domains = signal('');
  protected readonly prompt = signal(EXAMPLES[0].prompt);
  protected readonly running = signal(false);
  protected readonly error = signal('');
  private readonly history = signal<ApiMessage[]>([]);

  /** The options sent to the backend, which adds the tool. */
  private readonly options = computed(() => {
    const domains = this.domains()
      .split(/[\s,]+/)
      .map((d) => d.trim())
      .filter(Boolean);
    const maxUses = Math.max(1, Math.floor(this.maxUses() || 1));
    return { max_uses: maxUses, ...(domains.length ? { allowed_domains: domains } : {}) };
  });

  /** The tool as the backend sends it to the API. */
  protected readonly schema = computed(() => ({
    type: 'web_search_20250305',
    name: 'web_search',
    ...this.options(),
  }));

  /** Every block of Claude's reply; a paused turn can span several messages. */
  protected readonly blocks = computed<ContentBlock[]>(() =>
    this.history()
      .filter((m) => m.role === 'assistant' && typeof m.content !== 'string')
      .flatMap((m) => m.content as ContentBlock[]),
  );

  protected readonly queries = computed(() =>
    this.blocks().flatMap((b) =>
      b.type === 'server_tool_use' && b.name === 'web_search' ? [String(b.input['query'] ?? '')] : [],
    ),
  );

  /** Every page found, once each, in the order found. */
  protected readonly sources = computed(() => {
    const seen = new Map<string, WebSearchResult>();
    for (const b of this.blocks()) {
      if (b.type === 'web_search_tool_result' && Array.isArray(b.content)) {
        for (const result of b.content) {
          if (!seen.has(result.url)) seen.set(result.url, result);
        }
      }
    }
    return [...seen.values()];
  });

  protected readonly failures = computed(() =>
    this.blocks().flatMap((b) =>
      b.type === 'web_search_tool_result' && !Array.isArray(b.content) ? [b.content.error_code] : [],
    ),
  );

  protected readonly answer = computed<AnswerPart[]>(() =>
    this.blocks().flatMap((b) =>
      b.type === 'text'
        ? [
            {
              text: b.text,
              citations: (b.citations ?? []).map((c) => ({
                url: c.url ?? '',
                domain: this.domainOf(c.url ?? ''),
                title: c.title ?? c.url ?? '',
                quote: c.cited_text ?? '',
              })),
            },
          ]
        : [],
    ),
  );

  protected async run(): Promise<void> {
    const text = this.prompt().trim();
    if (!text || this.running()) return;
    const webSearch = this.options();
    this.history.set([]);
    this.error.set('');
    this.running.set(true);
    try {
      await runConversation(
        this.api,
        [{ role: 'user', content: text }],
        [],
        (history) => this.history.set(history),
        (history) => this.api.createMessage(history, [], undefined, { webSearch }),
      );
    } catch (error) {
      this.error.set(error instanceof Error ? error.message : String(error));
    }
    this.running.set(false);
  }

  protected domainOf(url: string): string {
    try {
      return new URL(url).hostname.replace(/^www\./, '');
    } catch {
      return url;
    }
  }
}
