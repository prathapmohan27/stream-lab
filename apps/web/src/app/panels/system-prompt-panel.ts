import { Component, inject, signal } from '@angular/core';
import { ClaudeApi, StreamEnd } from '../claude-api';
import { LabStore } from '../lab-store';

interface Column {
  label: string;
  system?: string;
  text: string;
  status: 'idle' | 'streaming' | StreamEnd | 'error';
}

/**
 * Sets the system prompt for new conversations, and runs one question twice
 * (with and without a system prompt) side by side.
 */
@Component({
  selector: 'lab-system-prompt-panel',
  template: `
    <h2><span class="step">0</span> System prompt</h2>
    <p class="hint">
      The system prompt is sent with <em>every</em> request, ahead of the messages. It sets the
      model's role, tone and rules. The user never sees it, but every answer is shaped by it.
    </p>

    <label class="row">
      <input
        type="checkbox"
        [checked]="!store.useSystemPrompt()"
        (change)="store.useSystemPrompt.set(!$any($event.target).checked)"
      />
      No system prompt
    </label>
    <textarea
      rows="3"
      [disabled]="!store.useSystemPrompt()"
      [value]="store.systemPrompt()"
      (input)="store.systemPrompt.set($any($event.target).value)"
    ></textarea>
    <div class="row">
      <button type="button" [disabled]="store.streaming()" (click)="store.startConversation()">
        Start new conversation with this setting
      </button>
    </div>

    <h3>Compare: same question, with and without</h3>
    <p class="hint">
      Uses the stateless route <code>POST /claude/chat/stream</code> twice at once. If the backend
      sets <code>CLAUDE_SYSTEM_PROMPT</code>, the "without" side gets that default instead of
      nothing.
    </p>
    <div class="row">
      <input
        class="grow"
        [value]="question()"
        (input)="question.set($any($event.target).value)"
      />
      <button type="button" [disabled]="running()" (click)="compare()">Run both</button>
      <button type="button" class="secondary" [disabled]="!running()" (click)="abort?.abort()">
        Stop
      </button>
    </div>
    <div class="columns">
      @for (column of columns(); track column.label) {
        <div class="column">
          <div class="column-head">
            <strong>{{ column.label }}</strong>
            <span class="badge">{{ column.status }}</span>
          </div>
          <code class="system">system: {{ column.system ?? '(none)' }}</code>
          <div class="answer">{{ column.text }}</div>
        </div>
      }
    </div>
  `,
  styles: `
    textarea { width: 100%; }
    .grow { flex: 1; }
    .columns { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; margin-top: 8px; }
    .column { border: 1px solid var(--border); border-radius: 8px; padding: 8px; min-height: 120px; }
    .column-head { display: flex; justify-content: space-between; margin-bottom: 4px; }
    .system { display: block; font-size: 11px; color: var(--muted); margin-bottom: 6px; white-space: pre-wrap; }
    .answer { white-space: pre-wrap; }
  `,
})
export class SystemPromptPanel {
  protected readonly store = inject(LabStore);
  private readonly api = inject(ClaudeApi);
  protected abort?: AbortController;

  protected readonly question = signal('What is a token in a language model?');
  protected readonly running = signal(false);
  protected readonly columns = signal<Column[]>([
    { label: 'With system prompt', text: '', status: 'idle' },
    { label: 'Without system prompt', text: '', status: 'idle' },
  ]);

  protected async compare(): Promise<void> {
    const system = this.store.systemPrompt().trim() || undefined;
    const messages = [{ role: 'user' as const, content: this.question() }];
    const abort = (this.abort = new AbortController());
    this.running.set(true);
    this.columns.set([
      { label: 'With system prompt', system, text: '', status: 'streaming' },
      { label: 'Without system prompt', text: '', status: 'streaming' },
    ]);

    // Both requests run at the same time; each fills its own column.
    await Promise.all(
      this.columns().map(async (column, i) => {
        try {
          const end = await this.api.streamStateless(
            messages,
            column.system,
            (chunk) => this.patch(i, (c) => ({ ...c, text: c.text + chunk })),
            abort.signal,
          );
          this.patch(i, (c) => ({ ...c, status: end }));
        } catch (error) {
          this.patch(i, (c) => ({ ...c, status: 'error', text: String(error) }));
        }
      }),
    );
    this.running.set(false);
  }

  private patch(i: number, change: (column: Column) => Column): void {
    this.columns.update((list) => list.map((c, j) => (j === i ? change(c) : c)));
  }
}
