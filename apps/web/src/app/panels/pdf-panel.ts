import { Component, inject, signal } from '@angular/core';
import { DecimalPipe } from '@angular/common';
import { ApiMessage, ClaudeApi, ContentBlock, Usage } from '../claude-api';
import { MAX_PDF_PAGES, PreparedDocument, documentFromUrl, prepareDocument } from '../documents';

/** The course's sample: four pages of Wikipedia's "Earth" article. */
const SAMPLE_PATH = 'samples/earth.pdf';

const PRESETS: { label: string; text: string }[] = [
  { label: 'Summary (the lesson)', text: 'Summarize the document in one sentence.' },
  {
    label: 'A table',
    text:
      "From the table of Earth's characteristics, give the aphelion, perihelion, mean radius, mass " +
      'and surface gravity, with their units, as a Markdown table.',
  },
  {
    label: 'The pictures',
    text: 'Describe each picture in the document: what it shows, and its caption.',
  },
  { label: 'The structure', text: "List the document's headings in order, as an outline." },
];

/** One question and its answer. */
interface Turn {
  question: string;
  /** Whether this turn's message carried the PDF. */
  withDocument: boolean;
  reply?: string;
  usage?: Usage;
  error?: string;
}

/**
 * The course's "PDF support" lesson: a PDF goes in a user message as a
 * document block, like an image, and Claude reads its text, tables, charts and
 * pictures. Follow-up questions keep the PDF in the history, so it is sent,
 * and paid for, again with every turn.
 */
@Component({
  selector: 'lab-pdf-panel',
  imports: [DecimalPipe],
  template: `
    <h2>PDF support</h2>
    <p class="hint">
      A PDF goes in a user message the way an image does. The block's <code>type</code> is
      <code>document</code> instead of <code>image</code>, and its <code>source</code> is base64 data
      with <code>media_type: "application/pdf"</code>, or a public URL. Put it before the question.
    </p>
    <p class="hint">
      The API turns each page into its text and an image of the page, so Claude reads the words,
      the tables, the charts and the pictures. That makes PDFs costly: a page is typically
      1,500–3,000 tokens of text plus up to 1,568 tokens of image. On this model a request takes at
      most {{ maxPages }} pages (600 on 1M-context models).
    </p>

    <div class="row">
      <button class="secondary" (click)="useSample()" [disabled]="busy()">Sample: earth.pdf</button>
      <label class="secondary upload">
        Upload a PDF…
        <input type="file" accept="application/pdf,.pdf"
               (change)="useFile($any($event.target).files?.[0]); $any($event.target).value = ''" hidden />
      </label>
      <input class="url" placeholder="or a PDF URL: https://…" [value]="url()"
             (input)="url.set($any($event.target).value)" (keydown.enter)="useUrl()" />
      <button class="secondary" (click)="useUrl()" [disabled]="!url().trim() || busy()">Use URL</button>
    </div>
    @if (loadError(); as e) {
      <div class="notice error">{{ e }}</div>
    }

    @if (doc(); as d) {
      <div class="doc">
        <span class="badge">{{ d.source.type }}</span>
        <a [href]="d.href" target="_blank" rel="noopener">{{ d.name }}</a>
        @if (d.bytes) { · {{ d.bytes / 1024 | number: '1.0-0' }} KB }
        @if (d.source.type === 'base64') { · {{ d.source.data.length / 1024 | number: '1.0-0' }} KB as base64 }
        @if (d.pages) { · {{ d.pages }} page{{ d.pages === 1 ? '' : 's' }} }
        @if (d.source.type === 'url') { · the API downloads it }
      </div>
      @if (d.href.endsWith(samplePath)) {
        <p class="hint credit">
          An excerpt of the Wikipedia article
          <a href="https://en.wikipedia.org/wiki/Earth" target="_blank" rel="noopener">"Earth"</a>, by
          Wikipedia contributors, under
          <a href="https://creativecommons.org/licenses/by-sa/4.0/" target="_blank" rel="noopener">CC BY-SA 4.0</a>.
        </p>
      }

      @for (turn of turns(); track $index) {
        <div class="turn">
          <div class="question">
            @if (turn.withDocument) { <span class="badge">document</span> }
            {{ turn.question }}
          </div>
          @if (turn.error) {
            <div class="notice error">{{ turn.error }}</div>
          } @else if (turn.reply === undefined) {
            <p class="hint">Reading the PDF…</p>
          } @else {
            <div class="reply">{{ turn.reply }}</div>
            @if (turn.usage; as u) {
              <div class="stats">
                {{ u.input_tokens | number }} input tokens · {{ u.output_tokens | number }} out
                @if ($index === 0 && d.pages) {
                  · about {{ u.input_tokens / d.pages | number: '1.0-0' }} per page, question included
                }
                @if ($index > 0) {
                  · the PDF was sent again, with the whole history
                }
              </div>
            }
          }
        </div>
      }

      <div class="row presets">
        @for (p of presets; track p.label) {
          <button class="link" (click)="question.set(p.text)" [disabled]="busy()">{{ p.label }}</button>
        }
      </div>
      <div class="row">
        <textarea rows="2" [value]="question()" (input)="question.set($any($event.target).value)"
                  (keydown.control.enter)="ask()" (keydown.meta.enter)="ask()"></textarea>
      </div>
      <div class="row">
        <button (click)="ask()" [disabled]="busy() || !question().trim()">
          {{ turns().length ? 'Ask a follow-up' : 'Ask' }}
        </button>
        <span class="spacer"></span>
        @if (turns().length) {
          <button class="link" (click)="restart()" [disabled]="busy()">Start over with this PDF</button>
        }
      </div>
    } @else {
      <p class="hint">Pick the sample, upload a PDF, or give a URL.</p>
    }
  `,
  styles: `
    textarea { flex: 1; font: inherit; }
    .url { flex: 1; min-width: 180px; }
    .upload { display: inline-block; padding: 6px 12px; border-radius: 6px; border: 1px solid var(--accent); color: var(--accent); cursor: pointer; }
    .doc { margin: 8px 0 4px; word-break: break-all; }
    .credit { font-size: 12px; }
    .presets { flex-wrap: wrap; gap: 14px; }
    .turn { border-top: 1px solid var(--border); margin-top: 10px; padding-top: 8px; }
    .question { background: var(--user-bg); padding: 6px 10px; border-radius: 6px; }
    .reply { white-space: pre-wrap; margin: 6px 0; }
    .stats { color: var(--muted); font-size: 12px; }
  `,
})
export class PdfPanel {
  private readonly api = inject(ClaudeApi);
  protected readonly maxPages = MAX_PDF_PAGES;
  protected readonly presets = PRESETS;
  protected readonly samplePath = SAMPLE_PATH;
  protected readonly doc = signal<PreparedDocument | null>(null);
  protected readonly url = signal('');
  protected readonly loadError = signal('');
  protected readonly question = signal(PRESETS[0].text);
  protected readonly turns = signal<Turn[]>([]);
  protected readonly busy = signal(false);
  /** What we send: the PDF in the first user message, then every turn since. */
  private history: ApiMessage[] = [];

  protected async useSample(): Promise<void> {
    await this.load(async () => {
      const response = await fetch(SAMPLE_PATH);
      if (!response.ok) throw new Error(`Couldn't load ${SAMPLE_PATH} (${response.status})`);
      const blob = await response.blob();
      return prepareDocument(new File([blob], 'earth.pdf', { type: 'application/pdf' }), new URL(SAMPLE_PATH, document.baseURI).href);
    });
  }

  protected async useFile(file: File | undefined): Promise<void> {
    if (file) await this.load(() => prepareDocument(file));
  }

  protected async useUrl(): Promise<void> {
    const url = this.url().trim();
    if (!url) return;
    await this.load(async () => documentFromUrl(url));
    if (!this.loadError()) this.url.set('');
  }

  protected restart(): void {
    this.history = [];
    this.turns.set([]);
  }

  /** The first question goes with the PDF; follow-ups add only text. */
  protected async ask(): Promise<void> {
    const doc = this.doc();
    const question = this.question().trim();
    if (!doc || !question || this.busy()) return;
    const withDocument = this.history.length === 0;
    const content: ContentBlock[] = withDocument
      ? [{ type: 'document', source: doc.source }, { type: 'text', text: question }]
      : [{ type: 'text', text: question }];
    const messages: ApiMessage[] = [...this.history, { role: 'user', content }];
    this.turns.update((turns) => [...turns, { question, withDocument }]);
    this.busy.set(true);
    const update = (change: Partial<Turn>) =>
      this.turns.update((turns) => [...turns.slice(0, -1), { ...turns[turns.length - 1], ...change }]);
    try {
      const response = await this.api.createMessage(messages, []);
      const reply = response.content.map((block) => (block.type === 'text' ? block.text : '')).join('');
      this.history = [...messages, { role: 'assistant', content: response.content }];
      update({ reply, usage: response.usage });
      this.question.set('');
    } catch (error) {
      // The question stays out of the history, so it can be asked again.
      update({ error: error instanceof Error ? error.message : String(error) });
    }
    this.busy.set(false);
  }

  private async load(make: () => Promise<PreparedDocument>): Promise<void> {
    this.loadError.set('');
    try {
      const doc = await make();
      const old = this.doc();
      if (old?.href.startsWith('blob:')) URL.revokeObjectURL(old.href);
      this.doc.set(doc);
      this.restart();
      this.question.set(PRESETS[0].text);
    } catch (error) {
      this.loadError.set(error instanceof Error ? error.message : String(error));
    }
  }
}
