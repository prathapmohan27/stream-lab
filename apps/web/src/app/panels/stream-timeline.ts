import { Component, computed, inject } from '@angular/core';
import { LabStore } from '../lab-store';

/** Every chunk the browser received, with its size and arrival time. */
@Component({
  selector: 'lab-stream-timeline',
  template: `
    <h2><span class="step">3</span> Stream timeline</h2>
    <p class="hint">
      Each row is one <code>reader.read()</code>: the bytes that had arrived by then. These are real
      measurements from your last message.
    </p>

    <div class="stats">
      <div><span>Time to first chunk</span><strong>{{ ms(store.firstChunkMs()) }}</strong></div>
      <div><span>Total time</span><strong>{{ ms(store.totalMs()) }}</strong></div>
      <div><span>Chunks</span><strong>{{ store.chunks().length }}</strong></div>
      <div><span>Bytes</span><strong>{{ totalBytes() }}</strong></div>
      <div><span>Ended</span><strong>{{ store.streamEnd() ?? (store.streaming() ? 'streaming…' : '–') }}</strong></div>
    </div>

    <div class="bars">
      @for (chunk of store.chunks(); track chunk.index) {
        <span
          class="bar"
          [style.left.%]="position(chunk.atMs)"
          [title]="'#' + chunk.index + ' at ' + chunk.atMs + ' ms'"
        ></span>
      }
    </div>

    <div class="table-wrap">
      <table>
        <thead><tr><th>#</th><th>+ms</th><th>bytes</th><th>text</th></tr></thead>
        <tbody>
          @for (chunk of store.chunks(); track chunk.index) {
            <tr>
              <td>{{ chunk.index }}</td>
              <td>{{ chunk.atMs }}</td>
              <td>{{ chunk.bytes }}</td>
              <td><code>{{ visible(chunk.text) }}</code></td>
            </tr>
          } @empty {
            <tr><td colspan="4" class="hint">Send a message to see its chunks.</td></tr>
          }
        </tbody>
      </table>
    </div>
  `,
  styles: `
    .stats { display: flex; flex-wrap: wrap; gap: 12px; margin-bottom: 8px; }
    .stats div { display: flex; flex-direction: column; }
    .stats span { font-size: 11px; color: var(--muted); }
    .bars { position: relative; height: 18px; background: var(--assistant-bg); border-radius: 4px; margin-bottom: 8px; }
    .bar { position: absolute; top: 2px; width: 2px; height: 14px; background: var(--accent); }
    .table-wrap { max-height: 260px; overflow: auto; }
    table { width: 100%; border-collapse: collapse; font-size: 13px; }
    th, td { text-align: left; padding: 2px 6px; border-bottom: 1px solid var(--border); }
  `,
})
export class StreamTimeline {
  protected readonly store = inject(LabStore);
  protected readonly totalBytes = computed(() =>
    this.store.chunks().reduce((sum, chunk) => sum + chunk.bytes, 0),
  );

  protected ms(value: number | null): string {
    return value === null ? '–' : `${value} ms`;
  }

  /** Where a chunk sits on the bar: its arrival time as a share of the total. */
  protected position(atMs: number): number {
    const chunks = this.store.chunks();
    const end = this.store.totalMs() ?? chunks[chunks.length - 1]?.atMs ?? 1;
    return Math.min(99, (atMs / Math.max(end, 1)) * 100);
  }

  /** Shows spaces and line breaks, which matter in a chunk. */
  protected visible(text: string): string {
    return JSON.stringify(text).slice(1, -1);
  }
}
