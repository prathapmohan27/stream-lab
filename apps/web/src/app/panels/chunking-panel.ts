import { Component, computed, signal } from '@angular/core';
import {
  SAMPLE_REPORT,
  chunkByChar,
  chunkBySection,
  chunkBySentence,
  sharedPrefixLength,
} from '../chunking';

type Strategy = 'size' | 'structure' | 'sentence';

interface ChunkView {
  /** The part repeated from the previous chunk. */
  overlap: string;
  rest: string;
  length: number;
  /** Mentions the search term. */
  match: boolean;
}

/**
 * Splits a document with the course's three chunking strategies and shows
 * the chunks, their overlap, and which ones a keyword would pull in.
 */
@Component({
  selector: 'lab-chunking-panel',
  template: `
    <h2>Text chunking strategies</h2>
    <p class="hint">
      RAG (retrieval augmented generation) answers questions about documents too big to put in
      the prompt: split them into <strong>chunks</strong>, find the chunks related to the
      question, and send only those. Chunking comes first and shapes everything after it. A chunk
      that mixes topics or loses its heading brings the wrong context along: in this report,
      "bug" is a bacterium in the medical section and a software defect in the engineering one,
      so a question about software bugs can retrieve the medical chunk.
    </p>

    <div class="row strategies">
      @for (s of strategies; track s.id) {
        <button [class.secondary]="strategy() !== s.id" (click)="strategy.set(s.id)">{{ s.label }}</button>
      }
    </div>
    @switch (strategy()) {
      @case ('size') {
        <p class="hint">
          <strong>Size-based</strong>: equal runs of characters. Simple and works on any text,
          code included, but it cuts words and sentences and can split a heading from its section.
          <strong>Overlap</strong> repeats the end of each chunk at the start of the next, giving
          back some context. Size-based with overlap is the usual choice in production: simple and
          reliable.
        </p>
        <div class="row">
          <label>chunk_size <input type="number" min="1" class="num" [value]="chunkSize()"
                 (input)="chunkSize.set(+$any($event.target).value)" /></label>
          <label>chunk_overlap <input type="number" min="0" class="num" [value]="chunkOverlap()"
                 (input)="chunkOverlap.set(+$any($event.target).value)" /></label>
        </div>
      }
      @case ('structure') {
        <p class="hint">
          <strong>Structure-based</strong>: one chunk per section, split at each Markdown
          <code>## </code> heading. The cleanest chunks, but only for documents with reliable
          headings, like reports you format yourself; plain text and most PDFs have none. The
          course splits on <code>"\\n## "</code>, which drops the marker; this keeps each heading
          with its section.
        </p>
      }
      @case ('sentence') {
        <p class="hint">
          <strong>Sentence-based</strong>: split at whitespace after <code>.</code>,
          <code>!</code> or <code>?</code> (<code>(?&lt;=[.!?])\\s+</code>), then group sentences
          with an overlap. A middle ground: no cut words, no headings needed. The regex is a
          heuristic: it also splits after "Dr." and "e.g.", both in this report. Unlike the
          course's loop, this one stops once a chunk reaches the end, instead of adding a last
          chunk of only the overlap.
        </p>
        <div class="row">
          <label>max_sentences_per_chunk <input type="number" min="1" class="num" [value]="maxSentences()"
                 (input)="maxSentences.set(+$any($event.target).value)" /></label>
          <label>overlap_sentences <input type="number" min="0" class="num" [value]="sentenceOverlap()"
                 (input)="sentenceOverlap.set(+$any($event.target).value)" /></label>
        </div>
      }
    }
    <p class="hint">
      <strong>Semantic</strong> chunking (not shown) splits into sentences, measures how related
      neighbouring sentences are with NLP, and groups related ones: the most relevant chunks, but
      expensive and harder to build. No strategy is best for everything: it's a trade between
      effort and chunk quality.
    </p>

    <div class="row">
      <label>Highlight chunks mentioning
        <input class="term" [value]="term()" (input)="term.set($any($event.target).value)" /></label>
      <span class="hint">{{ matchCount() }} of {{ chunks().length }} chunks</span>
    </div>

    @if (result().error; as error) {
      <div class="notice error">{{ error }}</div>
    }
    <ol class="chunks">
      @for (chunk of chunks(); track $index) {
        <li [class.match]="chunk.match">
          <div class="meta">chunk {{ $index + 1 }} · {{ chunk.length }} chars</div>
          <div class="text"><mark class="overlap" [hidden]="!chunk.overlap">{{ chunk.overlap }}</mark>{{ chunk.rest }}</div>
        </li>
      }
    </ol>

    <details>
      <summary>Document ({{ document().length }} chars) — edit it to try your own</summary>
      <textarea rows="16" [value]="document()" (input)="document.set($any($event.target).value)"></textarea>
      <button class="link" (click)="document.set(sample)">Reset to the sample report</button>
    </details>
  `,
  styles: `
    .strategies { flex-wrap: wrap; }
    .num { width: 70px; }
    .term { width: 140px; }
    textarea { width: 100%; font-family: monospace; font-size: 12px; }
    .chunks { padding-left: 24px; }
    .chunks li { border: 1px solid var(--border); border-radius: 6px; padding: 6px 8px; margin: 6px 0; }
    .chunks li.match { border-color: var(--accent); box-shadow: 0 0 0 1px var(--accent); }
    .meta { color: var(--muted); font-size: 12px; }
    .text { white-space: pre-wrap; font-family: monospace; font-size: 12px; }
    .overlap { background: var(--assistant-bg); color: var(--muted); }
  `,
})
export class ChunkingPanel {
  protected readonly sample = SAMPLE_REPORT;
  protected readonly strategies: { id: Strategy; label: string }[] = [
    { id: 'size', label: 'Size-based' },
    { id: 'structure', label: 'Structure-based' },
    { id: 'sentence', label: 'Sentence-based' },
  ];
  protected readonly document = signal(SAMPLE_REPORT);
  protected readonly strategy = signal<Strategy>('size');
  protected readonly chunkSize = signal(150);
  protected readonly chunkOverlap = signal(20);
  protected readonly maxSentences = signal(5);
  protected readonly sentenceOverlap = signal(1);
  protected readonly term = signal('bug');

  /** The chunks, or why the settings can't make any. */
  protected readonly result = computed<{ chunks: string[]; overlap: boolean; error?: string }>(() => {
    const text = this.document();
    try {
      switch (this.strategy()) {
        case 'size':
          return {
            chunks: chunkByChar(text, this.chunkSize(), this.chunkOverlap()),
            overlap: this.chunkOverlap() > 0,
          };
        case 'structure':
          return { chunks: chunkBySection(text), overlap: false };
        case 'sentence':
          return {
            chunks: chunkBySentence(text, this.maxSentences(), this.sentenceOverlap()),
            overlap: this.sentenceOverlap() > 0,
          };
      }
    } catch (error) {
      return { chunks: [], overlap: false, error: error instanceof Error ? error.message : String(error) };
    }
  });

  protected readonly chunks = computed<ChunkView[]>(() => {
    const { chunks, overlap } = this.result();
    const term = this.term().trim().toLowerCase();
    return chunks.map((chunk, i) => {
      const shared = overlap && i > 0 ? sharedPrefixLength(chunks[i - 1], chunk) : 0;
      return {
        overlap: chunk.slice(0, shared),
        rest: chunk.slice(shared),
        length: chunk.length,
        match: !!term && chunk.toLowerCase().includes(term),
      };
    });
  });

  protected readonly matchCount = computed(() => this.chunks().filter((c) => c.match).length);
}
