import { Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { LabStore } from '../lab-store';

const SAMPLE =
  'Streaming lets you show an answer while the model is still writing it, token by token.';

/**
 * SIMULATION. Splits text into token-like pieces with a simple rule
 * (a leading space plus a word, a digit or a punctuation mark; long words cut
 * into sub-word pieces). Claude's real tokenizer is different and the backend
 * never sends token ids, so these are an illustration only.
 */
function fakeTokenize(text: string): string[] {
  const pieces = text.match(/ ?[A-Za-z]+| ?\d| ?[^\sA-Za-z\d]|\s+/g) ?? [];
  const tokens: string[] = [];
  for (let piece of pieces) {
    // Long words become several tokens, the way rare words do in real tokenizers.
    while (piece.trim().length > 6) {
      tokens.push(piece.slice(0, 5));
      piece = piece.slice(5);
    }
    tokens.push(piece);
  }
  return tokens;
}

/** SIMULATION. Groups tokens into "network chunks" of a few tokens each. */
function fakeChunks(tokens: string[]): number[][] {
  const sizes = [2, 1, 3, 1, 2, 4, 1]; // a fixed pattern, so replays look the same
  const chunks: number[][] = [];
  let i = 0;
  for (let n = 0; i < tokens.length; n++) {
    const size = sizes[n % sizes.length];
    chunks.push(tokens.slice(i, i + size).map((_, k) => i + k));
    i += size;
  }
  return chunks;
}

/** An animated walkthrough: tokenize → generate one token at a time → chunks. */
@Component({
  selector: 'lab-how-it-works',
  template: `
    <h2><span class="step">4</span> How it works</h2>
    <p class="banner">Simulation – not real tokenizer output</p>
    <p class="hint">
      Replaying {{ store.lastReply() ? 'your last reply' : 'a sample sentence (send a message to use your own reply)' }}.
    </p>
    <div class="row">
      <button type="button" (click)="play()">{{ playing() ? 'Restart' : 'Play' }}</button>
      <button type="button" class="secondary" (click)="showAll()">Show all</button>
      <span class="hint">{{ revealed() }} / {{ tokens().length }} tokens</span>
    </div>

    <h3>a. Tokenization</h3>
    <p class="hint">
      Before the model sees your text, it is cut into tokens: whole words, pieces of words, spaces
      and punctuation. The model only ever reads and writes tokens (as numbers).
    </p>
    <div class="tokens">
      @for (token of tokens(); track $index) {
        <span class="token" [class.dim]="$index >= revealed()" [style.background]="color($index)">{{ visible(token) }}</span>
      }
    </div>

    <h3>b. Generation, one token at a time</h3>
    <p class="hint">
      The model predicts the next token from everything before it (system prompt, history, and
      what it has written so far), appends it, and repeats until it decides to stop or reaches
      <code>max_tokens</code>.
    </p>
    <div class="generated">{{ generatedText() }}<span class="cursor">▍</span></div>

    <h3>c. Tokens → network chunks</h3>
    <p class="hint">Tokens leave the server in groups, so one chunk in the timeline is often several tokens:</p>
    <div class="chunks">
      @for (chunk of chunks(); track $index) {
        @if (chunk[0] < revealed()) {
          <span class="chunk">
            <span class="chunk-label">chunk {{ $index + 1 }}</span>
            @for (i of chunk; track i) {
              <span class="token" [style.background]="color(i)">{{ visible(tokens()[i]) }}</span>
            }
          </span>
        }
      }
    </div>
    <ul class="why">
      <li>The API streams text deltas, not token ids, and one delta can hold several tokens.</li>
      <li>The server and the network batch small writes together, so one <code>read()</code> in the browser can hold several deltas.</li>
      <li>A chunk can even end in the middle of a character's UTF-8 bytes; <code>TextDecoder</code> holds those bytes until the rest arrive.</li>
    </ul>
  `,
  styles: `
    .banner { background: var(--warn-bg); border: 1px solid var(--warn); border-radius: 6px; padding: 4px 8px; font-weight: 600; display: inline-block; }
    .tokens, .chunks { display: flex; flex-wrap: wrap; gap: 3px; margin-bottom: 8px; }
    .token { font-family: monospace; font-size: 13px; padding: 1px 3px; border-radius: 3px; white-space: pre; transition: opacity 0.2s; }
    .token.dim { opacity: 0.15; }
    .chunk { display: inline-flex; flex-wrap: wrap; gap: 2px; align-items: center; border: 1px dashed var(--muted); border-radius: 6px; padding: 2px 4px; }
    .chunk-label { font-size: 10px; color: var(--muted); margin-right: 2px; }
    .generated { white-space: pre-wrap; min-height: 2em; padding: 6px; background: var(--assistant-bg); border-radius: 6px; margin-bottom: 8px; }
    .cursor { color: var(--accent); }
    .why { margin: 0; padding-left: 20px; font-size: 13px; }
  `,
})
export class HowItWorks {
  protected readonly store = inject(LabStore);
  protected readonly tokens = computed(() => fakeTokenize(this.store.lastReply() || SAMPLE));
  protected readonly chunks = computed(() => fakeChunks(this.tokens()));
  protected readonly revealed = signal(0);
  protected readonly playing = signal(false);
  protected readonly generatedText = computed(() =>
    this.tokens().slice(0, this.revealed()).join(''),
  );
  private timer?: ReturnType<typeof setInterval>;

  constructor() {
    inject(DestroyRef).onDestroy(() => clearInterval(this.timer));
  }

  protected play(): void {
    clearInterval(this.timer);
    this.revealed.set(0);
    this.playing.set(true);
    this.timer = setInterval(() => {
      if (this.revealed() >= this.tokens().length) {
        clearInterval(this.timer);
        this.playing.set(false);
        return;
      }
      this.revealed.update((n) => n + 1);
    }, 120);
  }

  protected showAll(): void {
    clearInterval(this.timer);
    this.playing.set(false);
    this.revealed.set(this.tokens().length);
  }

  /** A pastel colour per token, so neighbours are easy to tell apart. */
  protected color(i: number): string {
    return `hsl(${(i * 47) % 360} 70% 85%)`;
  }

  protected visible(token: string): string {
    return token.replace(/ /g, '·').replace(/\n/g, '↵');
  }
}
