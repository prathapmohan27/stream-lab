import { Component, inject } from '@angular/core';
import { LabStore } from '../lab-store';

/** Message input, Send / Stop, the history and the reply as it streams in. */
@Component({
  selector: 'lab-chat-panel',
  template: `
    <h2><span class="step">1</span> Chat</h2>
    <p class="hint">
      Conversation:
      <code>{{ store.conversationId() ?? 'none yet (Send starts one)' }}</code>
    </p>

    <div class="messages">
      @for (message of store.history(); track $index) {
        <div class="bubble" [class.user]="message.role === 'user'">
          <span class="role">{{ message.role }}</span>{{ message.content }}
        </div>
      }
      @if (store.pendingText() !== null) {
        <div class="bubble user pending">
          <span class="role">user · sending</span>{{ store.pendingText() }}
        </div>
        <div class="bubble live">
          <span class="role">assistant · streaming</span>{{ store.liveReply() }}<span class="cursor">▍</span>
        </div>
      }
      @if (store.history().length === 0 && store.pendingText() === null) {
        <p class="hint">No messages yet.</p>
      }
    </div>

    @if (store.notice(); as notice) {
      <p class="notice" [class]="notice.kind">{{ notice.text }}</p>
    }

    <form (submit)="$event.preventDefault(); store.send()">
      <textarea
        rows="2"
        placeholder="Ask something… (an empty message shows the backend's 400)"
        [value]="store.draft()"
        (input)="store.draft.set($any($event.target).value)"
        (keydown.enter)="$event.preventDefault(); store.send()"
      ></textarea>
      <div class="row">
        <button type="submit" [disabled]="store.streaming()">Send</button>
        <button type="button" class="secondary" [disabled]="!store.streaming()" (click)="store.stop()">
          Stop
        </button>
        <span class="spacer"></span>
        <button type="button" class="link" [disabled]="store.streaming()" (click)="try404()">
          Try a 404
        </button>
      </div>
    </form>
  `,
  styles: `
    .messages { display: flex; flex-direction: column; gap: 6px; max-height: 360px; overflow: auto; margin-bottom: 8px; }
    .bubble { white-space: pre-wrap; padding: 8px 10px; border-radius: 8px; background: var(--assistant-bg); align-self: flex-start; max-width: 90%; }
    .bubble.user { background: var(--user-bg); align-self: flex-end; }
    .bubble.pending { opacity: 0.7; border: 1px dashed var(--border); }
    .bubble.live { outline: 2px solid var(--accent); }
    .role { display: block; font-size: 11px; text-transform: uppercase; color: var(--muted); margin-bottom: 2px; }
    .cursor { animation: blink 1s steps(1) infinite; color: var(--accent); }
    @keyframes blink { 50% { opacity: 0; } }
    textarea { width: 100%; }
  `,
})
export class ChatPanel {
  protected readonly store = inject(LabStore);

  /** Points at a conversation the server doesn't have, to show its 404. */
  protected try404(): void {
    this.store.conversationId.set('no-such-conversation');
    void this.store.refresh();
  }
}
