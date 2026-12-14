import { Component, computed, inject, signal } from '@angular/core';
import { DecimalPipe } from '@angular/common';
import { ClaudeApi } from '../claude-api';
import { SAMPLE_REPORT, chunkBySection } from '../chunking';
import { SearchResult, VectorIndex } from '../vector-index';

type Step = 'idle' | 'running' | 'done';

interface Ranked extends SearchResult<{ content: string }> {
  rank: number;
}

/**
 * The RAG flow end to end, the course's "Implementing the RAG flow": chunk
 * the report by section, embed every chunk, store them in a VectorIndex,
 * embed the question, and search the index for the closest chunks.
 */
@Component({
  selector: 'lab-rag-flow-panel',
  imports: [DecimalPipe],
  template: `
    <h2>The RAG flow</h2>
    <p class="hint">
      Chunking and embeddings put together. Five steps: <strong>1</strong> chunk the report by
      section, <strong>2</strong> embed each chunk (as a <code>document</code>), <strong>3</strong>
      add each embedding to a vector store along with its chunk's text, <strong>4</strong> embed
      the question (as a <code>query</code>), <strong>5</strong> search the store for the chunks
      closest to it. Steps 1 to 3 happen once per document; 4 and 5 happen for every question.
    </p>
    <p class="hint">
      The store keeps the text because a search has to give back something to put in a prompt,
      not numbers. Closeness is <strong>cosine distance</strong>: 0 means the embeddings point the
      same way, and lower means more similar.
    </p>

    <div class="row">
      <input class="question" [value]="question()" (input)="question.set($any($event.target).value)"
             (keydown.enter)="run()" />
      <label>k <input class="k" type="number" min="1" [max]="chunks.length" [value]="k()"
                      (input)="k.set(+$any($event.target).value || 1)" /></label>
      <button (click)="run()" [disabled]="running() || !question().trim()">Search</button>
      @if (index()) {
        <button class="secondary" (click)="reset()" [disabled]="running()">Rebuild the index</button>
      }
    </div>

    <ol class="steps">
      <li class="done">Chunk by section: {{ chunks.length }} chunks</li>
      <li [class]="steps().embedChunks">
        Embed the chunks
        @if (index()) { <span class="hint">· {{ chunkTokens() }} tokens, {{ dimensions() }} numbers each</span> }
      </li>
      <li [class]="steps().store">
        Store them in a VectorIndex
        @if (index(); as store) { <span class="hint">· {{ store.size }} entries</span> }
      </li>
      <li [class]="steps().embedQuery">
        Embed the question
        @if (queryTokens()) { <span class="hint">· {{ queryTokens() }} tokens</span> }
      </li>
      <li [class]="steps().search">
        <code>store.search(question, {{ k() }})</code>
      </li>
    </ol>

    @if (error()) {
      <div class="notice error">{{ error() }}</div>
    }

    @if (ranked().length) {
      <p class="hint">
        Every chunk, closest first. The top {{ k() }} are what the search returns, and what RAG
        would put in the prompt with the question.
      </p>
      @for (r of ranked(); track r.rank) {
        <div class="result" [class.picked]="r.rank < k()">
          <div class="head">
            <span class="rank">#{{ r.rank + 1 }}</span>
            <span class="title">{{ titleOf(r.document.content) }}</span>
            <span class="distance">{{ r.distance | number: '1.4-4' }}</span>
          </div>
          <div class="bar"><span [style.width.%]="barWidth(r.distance)"></span></div>
          <div class="content">{{ r.document.content.slice(0, 200) }}{{ r.document.content.length > 200 ? '…' : '' }}</div>
        </div>
      }
    }
  `,
  styles: `
    .question { flex: 1; font: inherit; }
    .k { width: 50px; }
    .steps { margin: 8px 0; padding-left: 22px; }
    .steps li { margin: 2px 0; color: var(--muted); }
    .steps li.running { color: var(--accent); }
    .steps li.done { color: inherit; }
    .steps li.done::marker { content: '✓ '; color: #16a34a; }
    .result { border: 1px solid var(--border); border-radius: 6px; padding: 6px 8px; margin: 6px 0; opacity: 0.55; }
    .result.picked { opacity: 1; border-color: var(--accent); }
    .head { display: flex; gap: 8px; align-items: baseline; }
    .rank { color: var(--muted); font-family: monospace; }
    .title { flex: 1; font-weight: 600; }
    .distance { font-family: monospace; }
    .bar { height: 4px; background: var(--border); border-radius: 2px; margin: 4px 0; }
    .bar span { display: block; height: 100%; background: var(--accent); border-radius: 2px; }
    .content { font-size: 12px; white-space: pre-wrap; color: var(--muted); }
  `,
})
export class RagFlowPanel {
  private readonly api = inject(ClaudeApi);
  /** Step 1: the same section chunks the chunking panel shows. */
  protected readonly chunks = chunkBySection(SAMPLE_REPORT);
  protected readonly question = signal('What did the software engineering dept do last year?');
  protected readonly k = signal(2);
  protected readonly running = signal(false);
  protected readonly error = signal('');
  /** Steps 2 and 3, kept so later questions skip them. */
  protected readonly index = signal<VectorIndex | null>(null);
  protected readonly chunkTokens = signal(0);
  protected readonly dimensions = signal(0);
  protected readonly queryTokens = signal(0);
  private readonly current = signal<'chunks' | 'query' | null>(null);
  /** Every chunk ranked, so the ones the search leaves out show too. */
  protected readonly ranked = signal<Ranked[]>([]);

  protected readonly steps = computed(() => {
    const at = this.current();
    const built: Step = this.index() ? 'done' : at === 'chunks' ? 'running' : 'idle';
    const searched: Step = this.ranked().length ? 'done' : 'idle';
    return {
      embedChunks: built,
      store: built,
      embedQuery: at === 'query' ? 'running' : searched,
      search: searched,
    };
  });

  protected reset(): void {
    this.index.set(null);
    this.ranked.set([]);
    this.queryTokens.set(0);
  }

  protected async run(): Promise<void> {
    const question = this.question().trim();
    if (this.running() || !question) return;
    this.running.set(true);
    this.error.set('');
    this.ranked.set([]);
    this.queryTokens.set(0);
    try {
      const store = this.index() ?? (await this.buildIndex());

      this.current.set('query');
      const query = await this.api.embed([question], 'query');
      this.queryTokens.set(query.total_tokens);

      const results = store.search(query.embeddings[0], store.size);
      this.ranked.set(results.map((r, rank) => ({ ...r, rank })));
    } catch (error) {
      this.error.set(error instanceof Error ? error.message : String(error));
    }
    this.current.set(null);
    this.running.set(false);
  }

  /** Steps 2 and 3: embed every chunk in one request, then store each one. */
  private async buildIndex(): Promise<VectorIndex> {
    this.current.set('chunks');
    const result = await this.api.embed(this.chunks, 'document');
    const store = new VectorIndex();
    result.embeddings.forEach((embedding, i) => store.addVector(embedding, { content: this.chunks[i] }));
    this.chunkTokens.set(result.total_tokens);
    this.dimensions.set(result.embeddings[0]?.length ?? 0);
    this.index.set(store);
    return store;
  }

  protected titleOf(chunk: string): string {
    return chunk.split('\n')[0].replace(/^#+\s*/, '');
  }

  /** Closer is longer: the bar spans the range of distances shown. */
  protected barWidth(distance: number): number {
    const all = this.ranked().map((r) => r.distance);
    const min = Math.min(...all);
    const max = Math.max(...all);
    return max === min ? 100 : 15 + (85 * (max - distance)) / (max - min);
  }
}
