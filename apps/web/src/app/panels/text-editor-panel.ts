import { Component, computed, inject, signal } from '@angular/core';
import { JsonPipe } from '@angular/common';
import { ApiMessage, ClaudeApi } from '../claude-api';
import { runConversation, textFromMessage } from '../tool-conversation';
import { SAMPLE_FILE, editLog, files, resetFiles } from '../text-editor';

const PROMPTS = [
  'Open the ./notes.md file and summarize its contents.',
  'Open the ./notes.md file, fix any typos, and add Meera to the attendees. ' +
    'Then create a ./action-items.txt file listing who should do what next.',
];

/**
 * The text editor tool: a tool Anthropic defines, so the request only names
 * it, and our code carries out its commands on a set of files.
 */
@Component({
  selector: 'lab-text-editor-panel',
  imports: [JsonPipe],
  template: `
    <h2>The text editor tool</h2>
    <p class="hint">
      Claude has a built-in text editor tool: it can view a file or folder (or some lines of a
      file), replace text, create files and insert lines. Anthropic defines the tool, so instead
      of a full schema the request sends only a stub naming its version, and Claude expands it.
      Running the commands is still our job.
    </p>
    <pre>{{ stub | json }}</pre>
    <p class="hint">
      The version depends on the model (the course's <code>get_text_edit_schema(model)</code>):
      Claude 3 models take <code>text_editor_20250124</code> / <code>str_replace_editor</code>,
      later ones the stub above. The backend owns the model, so it adds the stub when the request
      sets <code>text_editor: true</code>.
    </p>
    <p class="hint">
      Commands arrive as <code>tool_use</code> input with a <code>command</code>:
      <code>view</code> (<code>path</code>, <code>view_range</code>), <code>create</code>
      (<code>path</code>, <code>file_text</code>), <code>str_replace</code> (<code>path</code>,
      <code>old_str</code>, <code>new_str</code>; the text must occur exactly once) and
      <code>insert</code> (<code>path</code>, <code>insert_line</code>,
      <code>insert_text</code>). Any text file works: here it's Markdown notes. These files live in the browser, so Claude can't touch your
      disk. On disk, every <code>path</code> must be kept inside one project folder: it's
      untrusted model output.
    </p>

    <h3>Files</h3>
    <div class="row tabs">
      @for (name of fileNames(); track name) {
        <button [class.secondary]="name !== shown()" (click)="selected.set(name)">{{ name }}</button>
      }
      <button class="link" (click)="reset()" [disabled]="running()">Reset files</button>
    </div>
    @if (shown(); as name) {
      <pre>{{ files()[name] }}</pre>
    }

    <h3>Ask Claude</h3>
    <div class="row presets">
      @for (p of prompts; track p) {
        <button class="secondary" (click)="prompt.set(p)">{{ p }}</button>
      }
    </div>
    <div class="row">
      <textarea rows="2" [value]="prompt()" (input)="prompt.set($any($event.target).value)"></textarea>
      <button (click)="run()" [disabled]="running() || !prompt().trim()">Run conversation</button>
    </div>
    @if (error()) {
      <div class="notice error">{{ error() }}</div>
    }

    @if (editLog().length) {
      <h3>Commands run</h3>
      <ol class="log">
        @for (entry of editLog(); track $index) {
          <li><code>{{ entry.command }}</code> {{ entry.path }}</li>
        }
      </ol>
    }

    @for (message of history(); track $index) {
      @if (message.role === 'assistant' || $index > 0) {
        <div class="message" [class.user]="message.role === 'user'">
          <code class="role">{{ message.role }}</code>
          @if (typeof message.content === 'string') {
            <span class="text">{{ message.content }}</span>
          } @else {
            @for (block of message.content; track $index) {
              @switch (block.type) {
                @case ('text') { <p class="text">{{ $any(block).text }}</p> }
                @case ('tool_use') { <pre>{{ $any(block).input | json }}</pre> }
                @case ('tool_result') {
                  <details>
                    <summary [class.err]="$any(block).is_error">
                      tool_result{{ $any(block).is_error ? ' (error)' : '' }}
                    </summary>
                    <pre>{{ $any(block).content }}</pre>
                  </details>
                }
              }
            }
          }
        </div>
      }
    }
    @if (running()) {
      <p class="hint">Waiting for Claude…</p>
    }
    @if (finalText()) {
      <div class="notice info"><strong>Final answer:</strong> <span class="text">{{ finalText() }}</span></div>
    }
  `,
  styles: `
    textarea { flex: 1; font: inherit; }
    .tabs, .presets { flex-wrap: wrap; }
    .presets button { font-size: 12px; padding: 3px 8px; text-align: left; }
    .log { padding-left: 20px; margin: 0 0 8px; }
    .message { border-left: 3px solid var(--border); padding: 4px 8px; margin: 8px 0; }
    .message.user { border-left-color: var(--accent); }
    .role { display: block; color: var(--muted); margin-bottom: 2px; }
    .text { white-space: pre-wrap; }
    .err { color: var(--error, #c00); }
    pre { max-height: 320px; overflow: auto; font-size: 12px; background: var(--assistant-bg); padding: 8px; border-radius: 6px; }
  `,
})
export class TextEditorPanel {
  private readonly api = inject(ClaudeApi);
  protected readonly stub = { type: 'text_editor_20250728', name: 'str_replace_based_edit_tool' };
  protected readonly prompts = PROMPTS;
  protected readonly files = files;
  protected readonly editLog = editLog;
  protected readonly fileNames = computed(() => Object.keys(files()).sort());
  protected readonly selected = signal(SAMPLE_FILE);
  /** The selected file, or the first one if it no longer exists. */
  protected readonly shown = computed(() =>
    this.selected() in files() ? this.selected() : this.fileNames()[0],
  );
  protected readonly prompt = signal(PROMPTS[0]);
  protected readonly running = signal(false);
  protected readonly history = signal<ApiMessage[]>([]);
  protected readonly finalText = signal('');
  protected readonly error = signal('');

  protected async run(): Promise<void> {
    const text = this.prompt().trim();
    if (!text || this.running()) return;
    editLog.set([]);
    this.history.set([]);
    this.finalText.set('');
    this.error.set('');
    this.running.set(true);
    try {
      const { response } = await runConversation(
        this.api,
        [{ role: 'user', content: text }],
        [],
        (history) => this.history.set(history),
        // No tools of our own: only the text editor, added by the backend.
        (history) => this.api.createMessage(history, [], undefined, { textEditor: true }),
      );
      this.finalText.set(textFromMessage(response.content));
    } catch (error) {
      this.error.set(error instanceof Error ? error.message : String(error));
    }
    this.running.set(false);
  }

  protected reset(): void {
    resetFiles();
    this.selected.set(SAMPLE_FILE);
  }
}
