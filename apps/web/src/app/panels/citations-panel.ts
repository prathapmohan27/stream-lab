import { Component, computed, inject, signal } from '@angular/core';
import { DecimalPipe, JsonPipe } from '@angular/common';
import { Citation, ClaudeApi, ContentBlock, Usage } from '../claude-api';
import { SAMPLE_REPORT } from '../chunking';
import { DocumentBlock, prepareDocument } from '../documents';

type SourceKind = 'pdf' | 'text';

const PDF_PATH = 'samples/earth.pdf';

const SOURCES: Record<SourceKind, { label: string; title: string; question: string }> = {
  pdf: {
    label: 'earth.pdf (PDF: page citations)',
    title: 'earth.pdf',
    question: "How did Earth's atmosphere and oceans form?",
  },
  text: {
    label: 'Northwind Labs report (plain text: character citations)',
    title: 'Northwind Labs annual report',
    // The report uses "bug" for both a bacterium and a software defect.
    question: 'What does the report say about bugs?',
  },
};

/** A citation with its number in the answer. */
interface Numbered extends Citation {
  n: number;
}

/** A piece of the answer: a text block and the citations that back it. */
interface Part {
  text: string;
  citations: Numbered[];
}

/** A stretch of the plain-text document, and which citations quote it. */
interface Segment {
  text: string;
  cited: number[];
}

/**
 * The course's "Citations" lesson: a document block with a title and
 * `citations: { enabled: true }` makes Claude's answer say where each claim
 * came from, as numbered markers here. A PDF's citations name pages; a
 * plain-text document's name character positions, which are highlighted in
 * the document.
 */
@Component({
  selector: 'lab-citations-panel',
  imports: [DecimalPipe, JsonPipe],
  template: `
    <h2>Citations</h2>
    <p class="hint">
      Without citations, a reader can't tell whether an answer came from your document or from
      Claude's own knowledge. Give the document block a <code>title</code> and
      <code>citations: &#123; enabled: true &#125;</code>, and the answer comes back as several
      <code>text</code> blocks. Each block's <code>citations</code> list the passages that back it:
      the <code>cited_text</code>, the <code>document_index</code> and the
      <code>document_title</code>.
    </p>
    <p class="hint">
      A PDF's citations are a <code>page_location</code> with <code>start_page_number</code> and
      <code>end_page_number</code>. A plain-text document (<code>source.type: "text"</code>) gets a
      <code>char_location</code> with <code>start_char_index</code> and <code>end_char_index</code>.
      Both ends are exclusive, so page 4 alone is pages 4 to 5. Point at a marker to see its source,
      or click it to find it in the document.
    </p>

    <div class="row">
      <select [value]="kind()" (change)="setKind($any($event.target).value)" [disabled]="busy()">
        @for (k of kinds; track k) {
          <option [value]="k">{{ sources[k].label }}</option>
        }
      </select>
      <label>
        <input type="checkbox" [checked]="enabled()" (change)="enabled.set($any($event.target).checked)"
               [disabled]="busy()" />
        <code>citations.enabled</code>
      </label>
      <label><code>title</code> <input [value]="title()" (input)="title.set($any($event.target).value)" /></label>
    </div>
    <div class="row">
      <textarea rows="2" [value]="question()" (input)="question.set($any($event.target).value)"
                (keydown.control.enter)="ask()" (keydown.meta.enter)="ask()"></textarea>
      <button (click)="ask()" [disabled]="busy() || !question().trim()">Ask</button>
    </div>
    @if (busy()) { <p class="hint">Reading the document…</p> }
    @if (error(); as e) { <div class="notice error">{{ e }}</div> }

    @if (parts().length) {
      <h3>Answer</h3>
      <div class="answer">
        @for (part of parts(); track $index) {
          <span [class.cited]="part.citations.length">{{ part.text }}</span>
          @for (c of part.citations; track c.n) {
            <button class="marker" [class.active]="selected() === c.n" (click)="select(c.n)"
                    [title]="tooltip(c)">{{ c.n }}</button>
          }
        }
      </div>
      <div class="stats">
        {{ parts().length }} text block{{ parts().length === 1 ? '' : 's' }} ·
        {{ citations().length }} citation{{ citations().length === 1 ? '' : 's' }}
        @if (usage(); as u) { · {{ u.input_tokens | number }} input tokens · {{ u.output_tokens | number }} out }
      </div>
      @if (!citations().length) {
        <p class="hint">
          No citations{{ askedWithCitations() ? '' : ': they were off for this question' }}, so nothing
          shows which part of the document backs the answer.
        </p>
      }

      @if (selectedCitation(); as c) {
        <div class="source">
          <div><strong>[{{ c.n }}]</strong> <code>{{ c.type }}</code> · "{{ c.document_title }}"
            (document {{ c.document_index }}) · {{ where(c) }}
            @if (c.type === 'page_location') {
              · <a [href]="pdfPath + '#page=' + c.start_page_number" target="_blank" rel="noopener">open the page</a>
            }
          </div>
          <blockquote>{{ c.cited_text }}</blockquote>
        </div>
      }

      @if (segments().length) {
        <details open>
          <summary class="hint">The document, with the cited passages highlighted</summary>
          <div class="doc">
            @for (s of segments(); track $index) {
              @if (s.cited.length) {
                <mark tabindex="0" [class.active]="s.cited.includes(selected() ?? -1)" (click)="select(s.cited[0])"
                      (keydown.enter)="select(s.cited[0])"
                      [title]="'Cited by ' + s.cited.join(', ')">{{ s.text }}</mark>
              } @else {
                <span>{{ s.text }}</span>
              }
            }
          </div>
        </details>
      }

      <details>
        <summary class="hint">The reply's content blocks, as the API sent them</summary>
        <pre>{{ raw() | json }}</pre>
      </details>
    }

    @if (kind() === 'pdf') {
      <p class="hint credit">
        earth.pdf: an excerpt of the Wikipedia article
        <a href="https://en.wikipedia.org/wiki/Earth" target="_blank" rel="noopener">"Earth"</a>, by
        Wikipedia contributors, under
        <a href="https://creativecommons.org/licenses/by-sa/4.0/" target="_blank" rel="noopener">CC BY-SA 4.0</a>.
      </p>
    }
  `,
  styles: `
    textarea { flex: 1; font: inherit; }
    select { font: inherit; padding: 5px; }
    .answer { line-height: 1.7; white-space: pre-wrap; }
    .answer .cited { background: var(--highlight); }
    .marker { font-size: 10px; padding: 0 5px; margin: 0 2px; vertical-align: super; border-radius: 8px; line-height: 1.4; }
    .marker.active { background: #1d4ed8; border-color: #1d4ed8; }
    .stats { color: var(--muted); font-size: 12px; margin: 6px 0; }
    .source { border: 1px solid var(--border); border-left: 4px solid #1d4ed8; border-radius: 6px; padding: 6px 10px; margin: 8px 0; }
    blockquote { margin: 6px 0 0; white-space: pre-wrap; color: #374151; }
    .doc { white-space: pre-wrap; font-size: 13px; max-height: 360px; overflow: auto; background: var(--assistant-bg); padding: 8px; border-radius: 6px; }
    .doc mark { background: #fde68a; cursor: pointer; }
    .doc mark.active { background: #93c5fd; }
    pre { max-height: 300px; overflow: auto; font-size: 12px; background: var(--assistant-bg); padding: 8px; border-radius: 6px; }
    .credit { font-size: 12px; margin-top: 10px; }
  `,
})
export class CitationsPanel {
  private readonly api = inject(ClaudeApi);
  protected readonly sources = SOURCES;
  protected readonly kinds = Object.keys(SOURCES) as SourceKind[];
  protected readonly pdfPath = PDF_PATH;
  protected readonly kind = signal<SourceKind>('pdf');
  protected readonly enabled = signal(true);
  protected readonly title = signal(SOURCES.pdf.title);
  protected readonly question = signal(SOURCES.pdf.question);
  protected readonly busy = signal(false);
  protected readonly error = signal('');
  protected readonly raw = signal<ContentBlock[]>([]);
  protected readonly usage = signal<Usage | undefined>(undefined);
  protected readonly askedWithCitations = signal(true);
  /** The plain text the last answer was about, to highlight its citations in. */
  private readonly askedText = signal<string | null>(null);
  protected readonly selected = signal<number | null>(null);

  /** The answer's text blocks, with their citations numbered in order. */
  protected readonly parts = computed<Part[]>(() => {
    let n = 0;
    return this.raw()
      .filter((block) => block.type === 'text')
      .map((block) => ({
        text: block.text,
        citations: (block.citations ?? []).map((c) => ({ ...c, n: ++n })),
      }));
  });

  protected readonly citations = computed(() => this.parts().flatMap((part) => part.citations));

  protected readonly selectedCitation = computed(() =>
    this.citations().find((c) => c.n === this.selected()),
  );

  /** The plain-text document cut at every citation's start and end. */
  protected readonly segments = computed<Segment[]>(() => {
    const text = this.askedText();
    if (text === null) return [];
    const ranges = this.citations().flatMap((c) =>
      c.type === 'char_location' && c.start_char_index !== undefined && c.end_char_index !== undefined
        ? [{ n: c.n, start: c.start_char_index, end: c.end_char_index }]
        : [],
    );
    const cuts = [...new Set([0, text.length, ...ranges.flatMap((r) => [r.start, r.end])])]
      .filter((i) => i >= 0 && i <= text.length)
      .sort((a, b) => a - b);
    const segments: Segment[] = [];
    for (let i = 0; i < cuts.length - 1; i++) {
      const [start, end] = [cuts[i], cuts[i + 1]];
      const cited = ranges.filter((r) => r.start <= start && r.end >= end).map((r) => r.n);
      segments.push({ text: text.slice(start, end), cited });
    }
    return segments;
  });

  protected setKind(kind: SourceKind): void {
    this.kind.set(kind);
    this.title.set(SOURCES[kind].title);
    this.question.set(SOURCES[kind].question);
  }

  protected select(n: number): void {
    this.selected.set(this.selected() === n ? null : n);
  }

  /** Where a citation points, in words. Both ends are exclusive in the API. */
  protected where(c: Citation): string {
    if (c.type === 'page_location' && c.start_page_number !== undefined) {
      const last = (c.end_page_number ?? c.start_page_number + 1) - 1;
      return last > c.start_page_number ? `pages ${c.start_page_number}–${last}` : `page ${c.start_page_number}`;
    }
    if (c.type === 'char_location' && c.start_char_index !== undefined) {
      return `characters ${c.start_char_index}–${c.end_char_index}`;
    }
    return c.type;
  }

  protected tooltip(c: Citation): string {
    return `${c.document_title ?? 'Document'}, ${this.where(c)}:\n"${c.cited_text ?? ''}"`;
  }

  protected async ask(): Promise<void> {
    const question = this.question().trim();
    if (!question || this.busy()) return;
    const kind = this.kind();
    const enabled = this.enabled();
    this.busy.set(true);
    this.error.set('');
    this.raw.set([]);
    this.usage.set(undefined);
    this.selected.set(null);
    try {
      const document = await this.documentBlock(kind, enabled);
      const response = await this.api.createMessage(
        [{ role: 'user', content: [document, { type: 'text', text: question }] }],
        [],
      );
      this.askedText.set(kind === 'text' ? SAMPLE_REPORT : null);
      this.askedWithCitations.set(enabled);
      this.raw.set(response.content);
      this.usage.set(response.usage);
    } catch (error) {
      this.error.set(error instanceof Error ? error.message : String(error));
    }
    this.busy.set(false);
  }

  private async documentBlock(kind: SourceKind, enabled: boolean): Promise<DocumentBlock> {
    const extra = { title: this.title().trim() || undefined, citations: { enabled } };
    if (kind === 'text') {
      return { type: 'document', source: { type: 'text', media_type: 'text/plain', data: SAMPLE_REPORT }, ...extra };
    }
    const response = await fetch(PDF_PATH);
    if (!response.ok) throw new Error(`Couldn't load ${PDF_PATH} (${response.status})`);
    const file = new File([await response.blob()], 'earth.pdf', { type: 'application/pdf' });
    const { source } = await prepareDocument(file, PDF_PATH);
    return { type: 'document', source, ...extra };
  }
}
