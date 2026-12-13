import { Component, inject, signal } from '@angular/core';
import { DatePipe, JsonPipe } from '@angular/common';
import { ApiMessage, ClaudeApi } from '../claude-api';
import { runConversation, runTools, textFromMessage } from '../tool-conversation';
import {
  SUPPORTED_DIRECTIVES,
  TOOL_SCHEMAS,
  ToolRun,
  getCurrentDatetime,
  reminders,
  runTool,
} from '../tool-functions';

/** Formats to try, including two that fail validation. */
const PRESETS = [
  { label: 'default', format: '%Y-%m-%d %H:%M:%S' },
  { label: 'time', format: '%H:%M' },
  { label: 'friendly', format: '%A, %B %d %Y at %I:%M %p' },
  { label: 'empty (invalid)', format: '' },
  { label: 'unknown code (invalid)', format: '%Q' },
];

interface CallLogEntry {
  call: string;
  result: ToolRun;
}

/**
 * Runs a tool function by hand, the way our code will run it when Claude
 * asks, shows the schema that describes it to Claude, then goes round the
 * whole loop: question, Claude's tool_use, our tool_result, Claude's answer.
 */
@Component({
  selector: 'lab-tool-functions-panel',
  imports: [DatePipe, JsonPipe],
  template: `
    <h2>Tool functions</h2>
    <p class="hint">
      A tool function is ordinary code Claude can ask us to run when it needs something it
      can't know, like the current time. Give it descriptive names, validate its inputs, and
      throw errors Claude can read: Claude sees the message and can retry with fixed arguments.
    </p>

    <h3><code>get_current_datetime(date_format = "%Y-%m-%d %H:%M:%S")</code></h3>
    <p class="hint">Supported directives: <code>{{ directives }}</code></p>

    <div class="row">
      <input [value]="dateFormat()" (input)="dateFormat.set($any($event.target).value)"
             placeholder="date_format" class="format" />
      <button (click)="run()">Run tool</button>
    </div>
    <div class="row presets">
      @for (preset of presets; track preset.label) {
        <button class="secondary" (click)="dateFormat.set(preset.format); run()">
          {{ preset.label }}
        </button>
      }
    </div>

    @if (log().length) {
      <h3>Calls (newest first)</h3>
      <ol class="log">
        @for (entry of log(); track $index) {
          <li>
            <code>{{ entry.call }}</code>
            @if ('output' in entry.result) {
              <div class="notice info">→ <code>{{ entry.result.output }}</code></div>
            } @else {
              <div class="notice error">
                Error (sent back to Claude): <code>{{ entry.result.error }}</code>
              </div>
            }
          </li>
        }
      </ol>
      <button class="link" (click)="log.set([])">Clear</button>
    }

    <h3>Tool schemas</h3>
    <p class="hint">
      Claude never sees the functions' code, only these schemas: a <code>name</code>, a
      <code>description</code> (what it does, when to use it, what it returns) and an
      <code>input_schema</code> in JSON Schema. Arguments with a default stay out of
      <code>required</code>.
    </p>
    <p class="hint">
      Once the loop works, adding a tool is the same four steps every time: write the function,
      write its schema, add the schema to <code>TOOL_SCHEMAS</code> (the list every request
      sends), and add a case for it to <code>callTool</code>, the router that runs a tool by name.
      <code>add_duration_to_datetime</code> is there because Claude isn't reliable at date
      arithmetic; <code>set_reminder</code> takes an action instead of fetching data.
    </p>
    @for (schema of schemas; track schema.name) {
      <details>
        <summary><code>{{ schema.name }}</code></summary>
        <pre>{{ schema | json }}</pre>
      </details>
    }

    <h3>Ask Claude with the tool</h3>
    <p class="hint">
      Every request passes all three schemas in <code>tools</code>. When Claude wants
      the tool it stops with <code>stop_reason: "tool_use"</code> and its reply holds a
      <code>tool_use</code> block (often after a <code>text</code> block) with an <code>id</code>,
      the tool's <code>name</code> and its <code>input</code>. We run the tool and answer in a
      <strong>user</strong> message of <code>tool_result</code> blocks, each carrying the
      <code>tool_use_id</code> it answers, so several calls can't get mixed up. The schema is sent
      again: Claude needs it to read the tool blocks in the history.
    </p>
    <p class="hint">
      <strong>Step</strong> sends one message and waits for you to run the tool.
      <strong>Run conversation</strong> is the loop: it keeps running tools and sending results
      until Claude's reply no longer asks for one, however many calls the question takes.
      The reminder question needs two tools in a row: Claude works out the date with
      <code>add_duration_to_datetime</code>, then passes the result to <code>set_reminder</code>.
    </p>
    <div class="row presets">
      @for (q of questions; track q) {
        <button class="secondary" (click)="question.set(q)">{{ q }}</button>
      }
    </div>
    <div class="row">
      <input class="question" [value]="question()" (input)="question.set($any($event.target).value)"
             (keydown.enter)="ask()" />
      <button class="secondary" (click)="ask()" [disabled]="asking() || !question().trim()">Step</button>
      <button (click)="runLoop()" [disabled]="asking() || !question().trim()">Run conversation</button>
    </div>
    @if (askError()) {
      <div class="notice error">{{ askError() }}</div>
    }

    @for (message of history(); track $index) {
      <div class="message" [class.user]="message.role === 'user'">
        <code class="role">{{ message.role }}</code>
        @if (typeof message.content === 'string') {
          <span class="text">{{ message.content }}</span>
        } @else {
          @for (block of message.content; track $index) {
            <div class="block">
              <span class="badge">{{ block.type }}</span>
              @switch (block.type) {
                @case ('text') {
                  <span class="text">{{ $any(block).text }}</span>
                }
                @case ('tool_use') {
                  <table class="kv">
                    <tr><th>id</th><td><code>{{ $any(block).id }}</code></td></tr>
                    <tr><th>name</th><td><code>{{ $any(block).name }}</code></td></tr>
                    <tr><th>input</th><td><code>{{ $any(block).input | json }}</code></td></tr>
                  </table>
                }
                @case ('tool_result') {
                  <table class="kv">
                    <tr><th>tool_use_id</th><td><code>{{ $any(block).tool_use_id }}</code></td></tr>
                    <tr><th>content</th><td><code>{{ $any(block).content }}</code></td></tr>
                    <tr><th>is_error</th><td><code>{{ $any(block).is_error }}</code></td></tr>
                  </table>
                }
              }
            </div>
          }
        }
      </div>
    }

    @if (reminders().length) {
      <h3>Reminders set by <code>set_reminder</code></h3>
      <ul class="log">
        @for (reminder of reminders(); track $index) {
          <li><code>{{ reminder.timestamp }}</code> {{ reminder.content }}
            <span class="hint">(set {{ reminder.setAt | date: 'mediumTime' }})</span></li>
        }
      </ul>
      <button class="link" (click)="reminders.set([])">Clear reminders</button>
    }

    @if (asking()) {
      <p class="hint">Waiting for Claude…</p>
    } @else if (stopReason()) {
      <p>
        <code>stop_reason</code>: <code>{{ stopReason() }}</code>
        @if (stopReason() === 'tool_use') {
          (Claude is waiting for the tool's result)
          <button (click)="sendToolResults()">Run the tool and send the result</button>
        }
      </p>
      @if (finalText()) {
        <div class="notice info"><strong>Final answer</strong> (<code>textFromMessage</code>): {{ finalText() }}</div>
      }
      <details>
        <summary>Raw <code>messages</code> ({{ history().length }} entries)</summary>
        <pre>{{ history() | json }}</pre>
      </details>
    }
  `,
  styles: `
    .format { width: 320px; font-family: monospace; }
    .presets { flex-wrap: wrap; }
    .presets button { font-size: 12px; padding: 3px 8px; }
    .log { padding-left: 20px; margin: 0 0 8px; }
    .log li { margin-bottom: 6px; }
    .question { flex: 1; }
    .message { border-left: 3px solid var(--border); padding: 4px 8px; margin: 8px 0; }
    .message.user { border-left-color: var(--accent); }
    .role { display: block; color: var(--muted); margin-bottom: 2px; }
    .block { border: 1px solid var(--border); border-radius: 6px; padding: 6px 8px; margin: 6px 0; display: flex; gap: 8px; align-items: flex-start; }
    .text { white-space: pre-wrap; }
    .kv { border-collapse: collapse; }
    .kv th { text-align: left; padding-right: 12px; color: var(--muted); font-weight: normal; }
    pre { max-height: 320px; overflow: auto; font-size: 12px; background: var(--assistant-bg); padding: 8px; border-radius: 6px; }
  `,
})
export class ToolFunctionsPanel {
  protected readonly presets = PRESETS;
  protected readonly schemas = TOOL_SCHEMAS;
  protected readonly reminders = reminders;
  protected readonly directives = SUPPORTED_DIRECTIVES.join(' ');
  protected readonly dateFormat = signal(PRESETS[0].format);
  protected readonly log = signal<CallLogEntry[]>([]);

  private readonly api = inject(ClaudeApi);
  protected readonly question = signal(
    'What is the exact time, formatted as HH:MM:SS?',
  );
  protected readonly asking = signal(false);
  protected readonly askError = signal('');
  /** Why Claude's last reply stopped; 'tool_use' means it wants a tool run. */
  protected readonly stopReason = signal<string | null>(null);
  protected readonly history = signal<ApiMessage[]>([]);
  /** The text of Claude's last reply, once it has stopped asking for tools. */
  protected readonly finalText = signal('');
  protected readonly questions = [
    'What is the exact time, formatted as HH:MM:SS?',
    'What day is 103 days from today?',
    "Set a reminder for my doctor's appointment. It's 177 days after Jan 1st, 2050.",
  ];

  /** Asks the question and loops through every tool call to the final answer. */
  protected async runLoop(): Promise<void> {
    const text = this.question().trim();
    if (!text || this.asking()) return;
    const messages: ApiMessage[] = [{ role: 'user', content: text }];
    this.history.set(messages);
    this.stopReason.set(null);
    this.finalText.set('');
    this.askError.set('');
    this.asking.set(true);
    try {
      const { response } = await runConversation(
        this.api,
        messages,
        TOOL_SCHEMAS,
        (history) => this.history.set(history),
      );
      this.stopReason.set(response.stop_reason);
      this.finalText.set(textFromMessage(response.content));
    } catch (error) {
      // The history shows how far the loop got.
      this.askError.set(error instanceof Error ? error.message : String(error));
    }
    this.asking.set(false);
  }

  /** Starts over with the question as the first user message. */
  protected async ask(): Promise<void> {
    const text = this.question().trim();
    if (!text || this.asking()) return;
    this.history.set([]);
    await this.send({ role: 'user', content: text });
  }

  /**
   * One step of the loop by hand: runs every tool_use block of Claude's last
   * reply and answers them all in one user message of tool_result blocks.
   */
  protected async sendToolResults(): Promise<void> {
    const history = this.history();
    const last = history[history.length - 1];
    if (!last || last.role !== 'assistant' || typeof last.content === 'string') {
      return;
    }
    const results = runTools(last.content);
    await this.send({ role: 'user', content: results });
  }

  /** Adds a user message, sends the whole history with the tools, records the reply. */
  private async send(message: ApiMessage): Promise<void> {
    const messages = [...this.history(), message];
    this.history.set(messages);
    this.stopReason.set(null);
    this.finalText.set('');
    this.asking.set(true);
    this.askError.set('');
    try {
      const response = await this.api.createMessage(messages, TOOL_SCHEMAS);
      // The full content, every block, not just the text.
      this.history.set([
        ...messages,
        { role: 'assistant', content: response.content },
      ]);
      this.stopReason.set(response.stop_reason);
      if (response.stop_reason !== 'tool_use') {
        this.finalText.set(textFromMessage(response.content));
      }
    } catch (error) {
      // Drop the unanswered message so the user can retry from where it was.
      this.history.set(messages.slice(0, -1));
      this.askError.set(error instanceof Error ? error.message : String(error));
    }
    this.asking.set(false);
  }

  protected run(): void {
    const dateFormat = this.dateFormat();
    const result = runTool(() => getCurrentDatetime(dateFormat));
    const call = `get_current_datetime(${JSON.stringify(dateFormat)})`;
    this.log.update((log) => [{ call, result }, ...log]);
  }
}
