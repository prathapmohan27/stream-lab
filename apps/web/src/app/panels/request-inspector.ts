import { Component, computed, inject } from '@angular/core';
import { JsonPipe } from '@angular/common';
import { BACKEND_MAX_TOKENS, BACKEND_MODEL } from '../backend-config';
import { LabStore } from '../lab-store';

/**
 * What the backend sends to Claude for the next turn. The API is stateless,
 * so every turn re-sends the whole history: watch the list grow.
 */
@Component({
  selector: 'lab-request-inspector',
  imports: [JsonPipe],
  template: `
    <h2><span class="step">2</span> Request inspector</h2>
    <p class="hint">
      Claude remembers nothing between calls. For each turn the backend sends the system prompt and
      the <strong>entire</strong> history again, plus the new message.
    </p>

    <table class="kv">
      <tr><th>model</th><td><code>{{ model }}</code></td></tr>
      <tr><th>max_tokens</th><td><code>{{ maxTokens }}</code></td></tr>
      <tr>
        <th>system</th>
        <td>
          <code>{{ store.serverConversation()?.system ?? '(none: the backend uses CLAUDE_SYSTEM_PROMPT if it sets one)' }}</code>
        </td>
      </tr>
      <tr>
        <th>messages</th>
        <td>{{ outgoing().length }} ({{ store.history().length }} re-sent + 1 new)</td>
      </tr>
    </table>

    <ol class="outgoing">
      @for (message of outgoing(); track $index) {
        <li [class.new]="message.isNew">
          <span class="tag">{{ message.isNew ? 'new this turn' : 're-sent' }}</span>
          <code>{{ message.role }}</code>: {{ message.content || '(empty)' }}
        </li>
      }
    </ol>

    <details>
      <summary>Raw <code>GET /claude/conversations/:id</code> (refetched after every turn)</summary>
      <pre>{{ store.serverConversation() | json }}</pre>
    </details>
  `,
  styles: `
    .kv { border-collapse: collapse; margin-bottom: 8px; }
    .kv th { text-align: left; padding-right: 12px; color: var(--muted); font-weight: normal; vertical-align: top; }
    .outgoing { padding-left: 20px; margin: 0 0 8px; }
    .outgoing li { padding: 2px 4px; border-radius: 4px; white-space: pre-wrap; }
    .outgoing li.new { background: var(--highlight); }
    .tag { font-size: 11px; color: var(--muted); margin-right: 6px; }
    pre { max-height: 240px; overflow: auto; font-size: 12px; }
  `,
})
export class RequestInspector {
  protected readonly store = inject(LabStore);
  protected readonly model = BACKEND_MODEL;
  protected readonly maxTokens = BACKEND_MAX_TOKENS;

  /** The history the server holds, plus the message being sent (or typed). */
  protected readonly outgoing = computed(() => [
    ...this.store.history().map((m) => ({ ...m, isNew: false })),
    {
      role: 'user' as const,
      content: this.store.pendingText() ?? this.store.draft(),
      isNew: true,
    },
  ]);
}
