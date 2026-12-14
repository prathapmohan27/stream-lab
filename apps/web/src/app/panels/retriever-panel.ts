import { Component, computed, inject, signal } from '@angular/core';
import { DecimalPipe } from '@angular/common';
import { Bm25Index } from '../bm25-index';
import { ClaudeApi } from '../claude-api';
import { SAMPLE_REPORT, chunkBySection } from '../chunking';
import { Retriever, SemanticIndex, reciprocalRankFusion } from '../retriever';

type Doc = { content: string };

interface Listed {
  document: Doc;
  distance?: number;
  score?: number;
}

/**
 * The course's "A multi-index RAG pipeline": a Retriever sends the question
 * to a semantic and a BM25 index and merges their rankings with reciprocal
 * rank fusion.
 */
@Component({
  selector: 'lab-retriever-panel',
  imports: [DecimalPipe],
  template: `
    <h2>Multi-index retrieval (hybrid search)</h2>
    <p class="hint">
      A <strong>Retriever</strong> holds several indexes that share one interface,
      <code>addDocuments()</code> and <code>search()</code>. Adding a chunk adds it to each index;
      a question goes to each, and the rankings are merged. Here: the semantic index (Voyage
      embeddings, cosine distance) and the BM25 index. Any other index with the same two methods
      could join.
    </p>
    <p class="hint">
      Their numbers can't be compared, a distance where lower is better and a BM25 score where
      higher is, so the merge uses only places in each ranking: <strong>reciprocal rank
      fusion</strong>. Each ranking a chunk appears in adds
      <code>1 / (k_rrf + rank)</code>, rank counted from 1. <code>k_rrf</code> is usually 60;
      the course's worked example uses 1, which makes first place count for much more.
    </p>

    <div class="row">
      <input class="question" [value]="question()" (input)="question.set($any($event.target).value)"
             (keydown.enter)="run()" />
      <label>k <input class="small" type="number" min="1" [max]="chunks.length" [value]="k()"
                      (input)="k.set(+$any($event.target).value || 1)" /></label>
      <label>k_rrf <input class="small" type="number" min="0" [value]="kRrf()"
                          (input)="kRrf.set(+$any($event.target).value || 0)" /></label>
      <button (click)="run()" [disabled]="running() || !question().trim()">Search</button>
    </div>
    @if (running()) {
      <p class="hint">{{ built ? 'Searching…' : 'Embedding the chunks, then searching…' }}</p>
    }
    @if (error()) {
      <div class="notice error">{{ error() }}</div>
    }

    @if (perIndex(); as lists) {
      <div class="columns">
        @for (list of lists; track $index; let i = $index) {
          <div>
            <div class="col-title">{{ indexNames[i] }}</div>
            @for (r of list; track $index; let rank = $index) {
              <div class="result">
                <span class="rank">{{ rank + 1 }}</span>
                <span class="title">{{ titleOf(r.document) }}</span>
                <span class="num">
                  @if (r.distance !== undefined) { {{ r.distance | number: '1.3-3' }} }
                  @else if (r.score !== undefined) { {{ r.score | number: '1.3-3' }} }
                </span>
              </div>
            } @empty {
              <p class="hint">No matches.</p>
            }
          </div>
        }
        <div>
          <div class="col-title">Fused · RRF score, higher is better</div>
          @for (r of fused(); track $index; let rank = $index) {
            <div class="result" [class.picked]="rank < k()">
              <span class="rank">{{ rank + 1 }}</span>
              <span class="title">{{ titleOf(r.document) }}</span>
              <span class="num">{{ r.score | number: '1.3-3' }}</span>
              <div class="sum">{{ formula(r.ranks) }}</div>
            </div>
          }
        </div>
      </div>
      <p class="hint">
        The top {{ k() }} of the fused ranking are what <code>retriever.search(question,
        {{ k() }}, {{ kRrf() }})</code> returns. Changing <code>k_rrf</code> re-fuses the same
        rankings without searching again.
      </p>
    }
  `,
  styles: `
    .question { flex: 1; font: inherit; }
    .small { width: 56px; }
    .columns { display: grid; grid-template-columns: repeat(3, 1fr); gap: 12px; margin-top: 8px; }
    .col-title { font-size: 12px; color: var(--muted); margin-bottom: 2px; }
    .result {
      display: flex; flex-wrap: wrap; gap: 6px; align-items: baseline;
      border: 1px solid var(--border); border-radius: 6px; padding: 5px 8px; margin: 5px 0;
    }
    .result.picked { border-color: var(--accent); background: color-mix(in srgb, var(--accent) 8%, transparent); }
    .rank { color: var(--muted); font-family: monospace; }
    .title { flex: 1; font-weight: 600; }
    .num { font-family: monospace; }
    .sum { flex-basis: 100%; font-family: monospace; font-size: 11px; color: var(--muted); }
  `,
})
export class RetrieverPanel {
  private readonly api = inject(ClaudeApi);
  protected readonly chunks = chunkBySection(SAMPLE_REPORT);
  /** The documents, one object each, shared by both indexes so fusion can match them. */
  private readonly documents: Doc[] = this.chunks.map((content) => ({ content }));
  protected readonly indexNames = ['Semantic · cosine distance, lower is better', 'BM25 · score, higher is better'];
  /** Built on the first search; a failed build is thrown away, not half kept. */
  private retriever: Retriever<Doc> | null = null;
  protected built = false;

  protected readonly question = signal('What happened with INC-2023-Q4-011?');
  protected readonly k = signal(3);
  protected readonly kRrf = signal(60);
  protected readonly running = signal(false);
  protected readonly error = signal('');
  protected readonly perIndex = signal<Listed[][] | null>(null);
  /** Re-fused whenever k_rrf changes. */
  protected readonly fused = computed(() => reciprocalRankFusion(this.perIndex() ?? [], this.kRrf()));

  protected async run(): Promise<void> {
    const question = this.question().trim();
    if (this.running() || !question) return;
    this.running.set(true);
    this.error.set('');
    try {
      if (!this.retriever) {
        const retriever = new Retriever<Doc>(
          new SemanticIndex<Doc>(async (texts, inputType) => (await this.api.embed(texts, inputType)).embeddings),
          new Bm25Index<Doc>(),
        );
        await retriever.addDocuments(this.documents);
        this.retriever = retriever;
        this.built = true;
      }
      const { perIndex } = await this.retriever.searchEach(question, this.kRrf());
      this.perIndex.set(perIndex as Listed[][]);
    } catch (error) {
      this.error.set(error instanceof Error ? error.message : String(error));
    }
    this.running.set(false);
  }

  protected titleOf(document: Doc): string {
    return document.content.split('\n')[0].replace(/^#+\s*/, '');
  }

  /** The RRF sum spelled out, e.g. "1/(60+1) semantic + 1/(60+2) bm25". */
  protected formula(ranks: (number | null)[]): string {
    const names = ['semantic', 'bm25'];
    return ranks
      .map((rank, i) => (rank === null ? '' : `1/(${this.kRrf()}+${rank}) ${names[i]}`))
      .filter(Boolean)
      .join(' + ');
  }
}
