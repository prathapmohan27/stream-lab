import { Component, computed, inject, signal } from '@angular/core';
import { DecimalPipe } from '@angular/common';
import { Bm25Index, TermMatch, tokenize } from '../bm25-index';
import { ClaudeApi } from '../claude-api';
import { SAMPLE_REPORT, chunkBySection } from '../chunking';
import { VectorIndex } from '../vector-index';

interface Row {
  chunk: number;
  score: number;
  matches: TermMatch[];
}

/**
 * BM25 lexical search over the report's sections, next to semantic search
 * for the same question: the course's "BM25 lexical search".
 */
@Component({
  selector: 'lab-bm25-panel',
  imports: [DecimalPipe],
  template: `
    <h2>BM25 lexical search</h2>
    <p class="hint">
      Semantic search matches meaning, so it can miss an exact term. Ask about incident
      <code>INC-2023-Q4-011</code> and it may rank a section that never mentions the ID, because
      the section reads like the question. <strong>Lexical search</strong> matches the words
      themselves. <strong>BM25</strong> ("Best Match 25") splits the question into terms, counts
      how many sections contain each one, gives rare terms more weight and common ones like
      "what" almost none, and ranks the sections that contain more of the heavy terms.
    </p>
    <p class="hint">
      The two find different things, so a RAG pipeline can run both and merge the results:
      <strong>hybrid search</strong>. BM25 runs here in the browser and needs no API; the
      comparison embeds with Voyage AI like the RAG flow above.
    </p>

    <div class="row">
      <input class="question" [value]="question()" (input)="question.set($any($event.target).value)" />
      <label>k <input class="k" type="number" min="1" [max]="chunks.length" [value]="k()"
                      (input)="k.set(+$any($event.target).value || 1)" /></label>
      <button class="secondary" (click)="compare()" [disabled]="running() || !question().trim()">
        Compare with semantic search
      </button>
    </div>
    @if (running()) {
      <p class="hint">Asking Voyage AI…</p>
    }
    @if (error()) {
      <div class="notice error">{{ error() }}</div>
    }

    <h3>1 · Terms and their weight</h3>
    <p class="hint">
      The question's terms, each with the number of the {{ chunks.length }} sections that contain
      it and its weight (IDF): the fewer sections, the heavier.
    </p>
    <div class="terms">
      @for (t of terms(); track t.term) {
        <span class="term" [style.--w]="t.idf / maxIdf()">
          <code>{{ t.term }}</code> {{ t.sections }}/{{ chunks.length }} · {{ t.idf | number: '1.2-2' }}
        </span>
      } @empty {
        <span class="hint">No terms.</span>
      }
    </div>

    <h3>2 · Ranked sections</h3>
    <div class="columns" [class.two]="semantic().length">
      <div>
        <div class="col-title">BM25 · score, higher is better</div>
        @for (r of ranked(); track r.chunk; let i = $index) {
          <div class="result" [class.picked]="i < k() && r.score > 0">
            <div class="head">
              <span class="rank">#{{ i + 1 }}</span>
              <span class="title">{{ titles[r.chunk] }}</span>
              <span class="num">{{ r.score | number: '1.3-3' }}</span>
            </div>
            <div class="matches">
              @for (m of r.matches; track m.term) {
                @if (m.count) {
                  <span><code>{{ m.term }}</code>×{{ m.count }} +{{ m.score | number: '1.2-2' }}</span>
                }
              }
              @if (r.score === 0) { <span class="hint">no query term</span> }
            </div>
          </div>
        }
      </div>
      @if (semantic().length) {
        <div>
          <div class="col-title">Semantic · cosine distance, lower is better</div>
          @for (r of semantic(); track r.chunk; let i = $index) {
            <div class="result" [class.picked]="i < k()">
              <div class="head">
                <span class="rank">#{{ i + 1 }}</span>
                <span class="title">{{ titles[r.chunk] }}</span>
                <span class="num">{{ r.distance | number: '1.4-4' }}</span>
              </div>
              <div class="matches">
                @if (hasExactTerm(r.chunk)) {
                  <span class="yes">contains {{ exactTerm() }}</span>
                } @else if (exactTerm()) {
                  <span class="no">no {{ exactTerm() }}</span>
                }
              </div>
            </div>
          }
        </div>
      }
    </div>
  `,
  styles: `
    .question { flex: 1; font: inherit; }
    .k { width: 50px; }
    h3 { font-size: 14px; margin: 14px 0 4px; }
    .terms { display: flex; flex-wrap: wrap; gap: 6px; }
    .term {
      border: 1px solid var(--border); border-radius: 4px; padding: 2px 6px; font-size: 12px;
      background: color-mix(in srgb, var(--accent) calc(var(--w) * 35%), transparent);
    }
    .columns { display: grid; gap: 12px; }
    .columns.two { grid-template-columns: 1fr 1fr; }
    .col-title { font-size: 12px; color: var(--muted); margin-bottom: 2px; }
    .result { border: 1px solid var(--border); border-radius: 6px; padding: 6px 8px; margin: 6px 0; opacity: 0.55; }
    .result.picked { opacity: 1; border-color: var(--accent); }
    .head { display: flex; gap: 8px; align-items: baseline; }
    .rank { color: var(--muted); font-family: monospace; }
    .title { flex: 1; font-weight: 600; }
    .num { font-family: monospace; }
    .matches { display: flex; flex-wrap: wrap; gap: 8px; font-size: 12px; margin-top: 2px; }
    .yes { color: #16a34a; }
    .no { color: #dc2626; }
  `,
})
export class Bm25Panel {
  private readonly api = inject(ClaudeApi);
  protected readonly chunks = chunkBySection(SAMPLE_REPORT);
  protected readonly titles = this.chunks.map((c) => c.split('\n')[0].replace(/^#+\s*/, ''));
  /** The course's flow: chunk by section, then add each chunk to the store. */
  private readonly store = (() => {
    const store = new Bm25Index();
    for (const chunk of this.chunks) store.addDocument({ content: chunk });
    return store;
  })();
  protected readonly question = signal('What happened with INC-2023-Q4-011?');
  protected readonly k = signal(3);
  protected readonly running = signal(false);
  protected readonly error = signal('');
  /** Semantic ranking for the question it was run with. */
  private readonly semanticRun = signal<{ question: string; rows: { chunk: number; distance: number }[] } | null>(null);
  /** Kept so a second comparison only embeds the question. */
  private vectors: VectorIndex<{ chunk: number }> | null = null;

  protected readonly terms = computed(() =>
    [...new Set(tokenize(this.question()))].map((term) => ({
      term,
      sections: this.chunks.filter((c) => tokenize(c).includes(term)).length,
      idf: this.store.idf(term),
    })),
  );
  protected readonly maxIdf = computed(() => Math.max(1e-9, ...this.terms().map((t) => t.idf)));

  /** Every section scored, best first: the top k are what search returns. */
  protected readonly ranked = computed<Row[]>(() =>
    this.chunks
      .map((_, chunk) => {
        const matches = this.store.explain(this.question(), chunk);
        return { chunk, matches, score: matches.reduce((sum, m) => sum + m.score, 0) };
      })
      .sort((a, b) => b.score - a.score),
  );

  /** Shown only while it belongs to the current question. */
  protected readonly semantic = computed(() => {
    const run = this.semanticRun();
    return run && run.question === this.question().trim() ? run.rows : [];
  });

  /** The question's most specific term (an ID, a number), for the semantic column. */
  protected readonly exactTerm = computed(
    () => tokenize(this.question()).find((t) => /\d/.test(t) && t.includes('-')) ?? '',
  );

  protected hasExactTerm(chunk: number): boolean {
    return !!this.exactTerm() && tokenize(this.chunks[chunk]).includes(this.exactTerm());
  }

  protected async compare(): Promise<void> {
    const question = this.question().trim();
    if (this.running() || !question) return;
    this.running.set(true);
    this.error.set('');
    try {
      if (!this.vectors) {
        const docs = await this.api.embed(this.chunks, 'document');
        const vectors = new VectorIndex<{ chunk: number }>();
        docs.embeddings.forEach((e, chunk) => vectors.addVector(e, { chunk }));
        this.vectors = vectors;
      }
      const query = await this.api.embed([question], 'query');
      const rows = this.vectors
        .search(query.embeddings[0], this.vectors.size)
        .map((r) => ({ chunk: r.document.chunk, distance: r.distance }));
      this.semanticRun.set({ question, rows });
    } catch (error) {
      this.error.set(error instanceof Error ? error.message : String(error));
    }
    this.running.set(false);
  }
}
