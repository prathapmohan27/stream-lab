import { Component, computed, inject, signal } from '@angular/core';
import { DecimalPipe } from '@angular/common';
import { ClaudeApi, EmbeddingInputType } from '../claude-api';
import { SAMPLE_REPORT, chunkBySection } from '../chunking';

interface Embedded {
  label: string;
  vector: number[];
}

/**
 * Text embeddings: turns a text, or every section of the sample report, into
 * a Voyage AI embedding and shows what one looks like.
 */
@Component({
  selector: 'lab-embeddings-panel',
  imports: [DecimalPipe],
  template: `
    <h2>Text embeddings</h2>
    <p class="hint">
      After chunking, RAG has to find the chunks that answer a question. Matching keywords fails
      on meaning: "How many bugs did engineers fix this year?" matches the medical chunk about a
      new bacterium just as well. <strong>Semantic search</strong> matches meaning instead, using
      <strong>embeddings</strong>: an embedding model turns a text into a long list of numbers
      that stands for what it means, so texts about the same thing get similar numbers. No single
      number means anything you can name; the model learns what they capture.
    </p>
    <p class="hint">
      Anthropic has no embedding model, so the course uses <strong>Voyage AI</strong>
      (<code>voyage-3-large</code>), with its own API key: <code>VOYAGE_API_KEY</code> in
      <code>apps/api/.env</code>. The backend calls Voyage, so the key never reaches the browser.
      <code>input_type</code> says how the text is used: <code>query</code> for a question,
      <code>document</code> for a chunk to search in.
    </p>

    <div class="row">
      <textarea rows="2" [value]="text()" (input)="text.set($any($event.target).value)"></textarea>
    </div>
    <div class="row">
      <label>input_type
        <select [value]="inputType()" (change)="inputType.set($any($event.target).value)">
          <option value="query">query</option>
          <option value="document">document</option>
          <option value="none">none</option>
        </select>
      </label>
      <label>model <input class="model" [value]="model()" (input)="model.set($any($event.target).value)" /></label>
      <button (click)="embedText()" [disabled]="running() || !text().trim()">Embed</button>
      <button class="secondary" (click)="embedReport()" [disabled]="running()">
        Embed the report's {{ sections.length }} sections (document)
      </button>
    </div>
    @if (running()) {
      <p class="hint">Asking Voyage AI…</p>
    }
    @if (error()) {
      <div class="notice error">{{ error() }}</div>
    }

    @if (results().length) {
      <p class="hint">
        {{ results().length }} embedding{{ results().length > 1 ? 's' : '' }} from
        <code>{{ usedModel() }}</code>, {{ tokens() }} tokens, {{ dimensions() }} numbers each.
        Each square below is one number: red above zero, blue below, stronger further from zero.
        Voyage scales each embedding to length 1, so the numbers are small.
      </p>
      @for (result of results(); track $index) {
        <div class="embedding">
          <div class="label">{{ result.label }}</div>
          <div class="values">
            {{ preview(result.vector) }}
            <span class="hint">min {{ min(result.vector) | number: '1.3-3' }} · max {{ max(result.vector) | number: '1.3-3' }}</span>
          </div>
          <div class="grid">
            @for (v of result.vector; track $index) {
              <span [style.background]="color(v)"></span>
            }
          </div>
        </div>
      }
    }
  `,
  styles: `
    textarea { flex: 1; font: inherit; }
    .model { width: 140px; }
    .embedding { border: 1px solid var(--border); border-radius: 6px; padding: 6px 8px; margin: 8px 0; }
    .label { font-weight: 600; margin-bottom: 4px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .values { font-family: monospace; font-size: 12px; margin-bottom: 6px; }
    .grid { display: grid; grid-template-columns: repeat(64, 1fr); gap: 1px; }
    .grid span { aspect-ratio: 1; }
  `,
})
export class EmbeddingsPanel {
  private readonly api = inject(ClaudeApi);
  protected readonly sections = chunkBySection(SAMPLE_REPORT);
  protected readonly text = signal('How many bugs did engineers fix this year?');
  protected readonly inputType = signal<'query' | 'document' | 'none'>('query');
  protected readonly model = signal('voyage-3-large');
  protected readonly running = signal(false);
  protected readonly error = signal('');
  protected readonly results = signal<Embedded[]>([]);
  protected readonly usedModel = signal('');
  protected readonly tokens = signal(0);
  protected readonly dimensions = computed(() => this.results()[0]?.vector.length ?? 0);
  /** The colour scale: the biggest absolute value across the results. */
  private readonly scale = computed(() =>
    Math.max(1e-9, ...this.results().flatMap((r) => r.vector.map(Math.abs))),
  );

  protected embedText(): Promise<void> {
    const text = this.text().trim();
    const type = this.inputType();
    return this.embed([text], [text], type === 'none' ? null : type);
  }

  /** Every section as a document: the chunks a search would look in. */
  protected embedReport(): Promise<void> {
    const labels = this.sections.map((s) => s.split('\n')[0].replace(/^#+\s*/, ''));
    return this.embed(this.sections, labels, 'document');
  }

  private async embed(texts: string[], labels: string[], inputType: EmbeddingInputType): Promise<void> {
    if (this.running()) return;
    this.running.set(true);
    this.error.set('');
    try {
      const result = await this.api.embed(texts, inputType, this.model().trim() || undefined);
      this.results.set(result.embeddings.map((vector, i) => ({ label: labels[i], vector })));
      this.usedModel.set(result.model);
      this.tokens.set(result.total_tokens);
    } catch (error) {
      this.error.set(error instanceof Error ? error.message : String(error));
    }
    this.running.set(false);
  }

  protected color(value: number): string {
    const strength = Math.min(1, Math.abs(value) / this.scale());
    return value >= 0 ? `rgba(220, 38, 38, ${strength})` : `rgba(37, 99, 235, ${strength})`;
  }

  /** The first numbers, the way the course's notebook prints them. */
  protected preview(vector: number[]): string {
    return `[${vector.slice(0, 8).map((v) => v.toFixed(4)).join(', ')}, …]`;
  }

  protected min(vector: number[]): number {
    return Math.min(...vector);
  }

  protected max(vector: number[]): number {
    return Math.max(...vector);
  }
}
