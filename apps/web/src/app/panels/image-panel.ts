import { Component, computed, inject, signal } from '@angular/core';
import { DecimalPipe } from '@angular/common';
import { ClaudeApi, ContentBlock, Usage } from '../claude-api';
import {
  ImageBlock,
  MAX_IMAGE_TOKENS,
  MAX_LONG_EDGE,
  PreparedImage,
  drawMarbles,
  imageTokens,
  prepareFile,
  prepareUrl,
} from '../images';

/** An image in the panel's list. */
interface LabImage extends PreparedImage {
  id: number;
  name: string;
  /** For a drawn marbles picture: how many there really are. */
  marbles?: number;
}

/** The course's satellite photos of properties, served from public/. */
const SAMPLE_PROPERTIES = [1, 2, 3, 4, 5, 6, 7].map((n) => `samples/properties/prop${n}.png`);

type Technique = 'simple' | 'steps' | 'one-shot' | 'fire' | 'custom';

const ANSWER_LINE = 'End with your count alone on the last line, as "Answer: N".';

/** The prompt each technique starts from. */
const PROMPTS: Record<Technique, string> = {
  simple: `How many marbles are in this image? ${ANSWER_LINE}`,
  steps: [
    'Count the marbles in this image carefully.',
    '1. Go through the marbles one at a time and give each one a number, saying where it is.',
    '2. Check that count a second way: start at the bottom left and count row by row, left to right.',
    '3. If the two counts differ, look again at the places where they disagree.',
    ANSWER_LINE,
  ].join('\n'),
  'one-shot': `How many marbles are in this last image? ${ANSWER_LINE}`,
  fire: `Analyze the attached satellite image of a property with these specific steps:

1. Residence identification: Locate the primary residence on the property by looking for:
   - The largest roofed structure
   - Typical residential features (driveway connection, regular geometry)
   - Distinction from other structures (garages, sheds, pools)

2. Tree overhang analysis: Examine all trees near the primary residence:
   - Identify any trees whose canopy extends directly over any portion of the roof
   - Estimate the percentage of roof covered by overhanging branches (0-25%, 25-50%, 50-75%, 75%+)
   - Note particularly dense areas of overhang

3. Fire risk assessment: For any overhanging trees, evaluate:
   - Potential wildfire vulnerability (ember catch points, continuous fuel paths to structure)
   - Proximity to chimneys, vents, or other roof openings if visible
   - Areas where branches create a "bridge" between wildland vegetation and the structure

4. Defensible space identification: Assess the property's overall vegetative structure:
   - Identify if trees connect to form a continuous canopy over or near the home
   - Note any obvious fuel ladders (vegetation that can carry fire from ground to tree to roof)

5. Fire risk rating: Based on your analysis, assign a Fire Risk Rating from 1-4:
   - Rating 1 (Low Risk): No tree branches overhanging the roof, good defensible space around the home
   - Rating 2 (Moderate Risk): Minimal overhang (<25% of roof), some separation between tree canopies
   - Rating 3 (High Risk): Significant overhang (25-50% of roof), connected tree canopies, multiple vulnerability points
   - Rating 4 (Severe Risk): Extensive overhang (>50% of roof), dense vegetation against structure

For each item above (1-5), write one sentence summarizing your findings, with your final response being the numerical rating.`,
  custom: 'What do you see in this image?',
};

const TECHNIQUES: { value: Technique; label: string }[] = [
  { value: 'simple', label: 'Marbles: simple question' },
  { value: 'steps', label: 'Marbles: step by step, then check' },
  { value: 'one-shot', label: 'Marbles: one-shot example' },
  { value: 'fire', label: 'Fire risk: satellite photo, step by step' },
  { value: 'custom', label: 'Your own prompt' },
];

/** One request and Claude's answer. */
interface Run {
  label: string;
  /** The one-shot example picture sent before the images, if any. */
  example?: { preview: string; marbles: number };
  images: number;
  /** Visual tokens we expect the images to cost. */
  imageTokens: number;
  /** The true marble count, when one drawn picture was sent. */
  truth?: number;
  /** Asked with the fire-risk prompt: its answer is a rating. */
  fire?: boolean;
  /** The one image asked about, shown with its answer. */
  thumbnail?: string;
  reply?: string;
  /** The number Claude settled on (see answerOf). */
  answer?: number;
  usage?: Usage;
  error?: string;
}

/**
 * The course's "Image support" lesson: images go in a user message as image
 * blocks before the text. A simple question about an image can be wrong;
 * prompting techniques (steps, a check, an example) fix it, so this panel
 * draws marbles whose count we know and grades each technique's answer.
 */
@Component({
  selector: 'lab-image-panel',
  imports: [DecimalPipe],
  template: `
    <h2>Image support</h2>
    <p class="hint">
      Claude reads images put in a user message as <code>image</code> blocks, with a
      <code>source</code> that is base64 data (<code>media_type</code> JPEG, PNG, GIF or WebP) or a
      public URL the API downloads itself. It works best with the images first, then the text. A
      request takes up to 100 images on this model (600 on 1M-context models), each at most 10 MB as
      base64 and 8,000 px a side.
    </p>
    <p class="hint">
      An image costs <code>⌈width / 28⌉ × ⌈height / 28⌉</code> tokens: one per 28 px square. Claude
      Haiku 4.5 reads up to {{ maxEdge | number }} px on the long edge and {{ maxTokens | number }} tokens,
      and the API shrinks a bigger image first, so this panel shrinks files to that size before
      sending them.
    </p>
    <p class="hint">
      Prompting matters as much as with text. "How many marbles?" can get a confident wrong count.
      Steps to follow, a second way to check, or an example with its answer help. So does splitting a
      big judgment into small ones, as the fire-risk prompt for satellite photos does.
    </p>

    <h3>Images</h3>
    <div class="row">
      <button class="secondary" (click)="addMarbles()" [disabled]="busy()">Draw marbles</button>
      <button class="secondary" (click)="addProperties()" [disabled]="busy()"
              title="The course's seven satellite photos of properties, for the fire-risk prompt">
        Sample properties
      </button>
      <label class="secondary upload">
        Upload…
        <input type="file" multiple accept="image/jpeg,image/png,image/gif,image/webp"
               (change)="addFiles($any($event.target).files); $any($event.target).value = ''" hidden />
      </label>
      <input class="url" placeholder="or an image URL: https://…" [value]="url()"
             (input)="url.set($any($event.target).value)" (keydown.enter)="addUrl()" />
      <button class="secondary" (click)="addUrl()" [disabled]="!url().trim()">Add URL</button>
    </div>
    <div class="drop" [class.over]="dragging()"
         (dragover)="$event.preventDefault(); dragging.set(true)" (dragleave)="dragging.set(false)"
         (drop)="drop($event)">
      @for (image of images(); track image.id) {
        <figure>
          <img [src]="image.preview" [alt]="image.name" />
          <figcaption>
            <strong>{{ image.name }}</strong>
            @if (image.source.type === 'url') { <span class="badge">url</span> } @else { <span class="badge">base64</span> }
            <br />
            @if (image.original; as o) {
              {{ o.width }}×{{ o.height }}
              @if (image.sent && (image.sent.width !== o.width || image.sent.height !== o.height)) {
                → {{ image.sent.width }}×{{ image.sent.height }}
              }
            } @else {
              size unknown here
            }
            @if (image.sent) { · ~{{ tokensOf(image) | number }} tokens }
            @if (image.base64Bytes) { · {{ image.base64Bytes / 1024 | number: '1.0-0' }} KB }
            @if (image.marbles !== undefined) {
              <br />
              <button class="link" (click)="toggleReveal(image.id)">
                {{ revealed().has(image.id) ? image.marbles + ' marbles' : 'show count' }}
              </button>
            }

          </figcaption>
          <button class="link remove" (click)="remove(image.id)" title="Remove">✕</button>
        </figure>
      } @empty {
        <p class="hint">Draw a marbles picture, upload images, or drop them here.</p>
      }
    </div>
    @if (images().length) {
      <p class="hint">
        {{ images().length }} image{{ images().length === 1 ? '' : 's' }} · ~{{ totalTokens() | number }} tokens of images
      </p>
    }
    @if (addError(); as e) {
      <div class="notice error">{{ e }}</div>
    }

    <h3>Prompt</h3>
    <div class="row">
      <select [value]="technique()" (change)="setTechnique($any($event.target).value)">
        @for (t of techniques; track t.value) {
          <option [value]="t.value">{{ t.label }}</option>
        }
      </select>
      @if (technique() === 'one-shot') {
        <span class="hint">Sends a second marbles picture first, with its count, as the example.</span>
      }
      @if (technique() === 'fire') {
        <span class="hint">Asks about each image in its own request, since the prompt is about one property.</span>
      }
    </div>
    <div class="row">
      <textarea rows="5" [value]="prompt()" (input)="prompt.set($any($event.target).value)"></textarea>
    </div>
    <div class="row">
      <button (click)="send()" [disabled]="busy() || !images().length || !prompt().trim()">Send</button>
      @if (oneMarblesImage()) {
        <button class="secondary" (click)="compare()" [disabled]="busy()"
                title="Ask about this picture three ways at once and check each count">
          Compare the three counting prompts
        </button>
      }
      @if (busy()) { <span class="hint">Asking Claude…</span> }
    </div>

    @for (run of runs(); track $index) {
      <div class="run">
        <div class="run-head">
          <strong>{{ run.label }}</strong>
          @if (run.truth !== undefined && run.answer !== undefined) {
            <span class="grade" [class.right]="run.answer === run.truth" [class.wrong]="run.answer !== run.truth">
              {{ run.answer === run.truth ? '✓' : '✗' }} said {{ run.answer }}, there are {{ run.truth }}
            </span>
          } @else if (run.truth !== undefined && run.reply !== undefined) {
            <span class="grade wrong">no answer found · there are {{ run.truth }}</span>
          } @else if (run.fire && run.answer !== undefined) {
            <span class="grade rating">fire risk rating {{ run.answer }}</span>
          }
        </div>
        @if (run.thumbnail) {
          <img class="thumb" [src]="run.thumbnail" alt="" />
        }
        @if (run.example; as ex) {
          <div class="hint example">
            <img [src]="ex.preview" alt="Example picture" /> Example sent first: "This image has {{ ex.marbles }} marbles."
          </div>
        }
        @if (run.error) {
          <div class="notice error">{{ run.error }}</div>
        } @else if (run.reply === undefined) {
          <p class="hint">Waiting for the reply…</p>
        } @else {
          <details [open]="runs().length === 1">
            <summary class="hint">Reply</summary>
            <div class="reply">{{ run.reply }}</div>
          </details>
          <div class="stats">
            {{ run.images }} image{{ run.images === 1 ? '' : 's' }}, ~{{ run.imageTokens | number }} tokens estimated
            @if (run.usage; as u) {
              · {{ u.input_tokens | number }} input tokens in all (images and text) · {{ u.output_tokens | number }} out
            }
          </div>
        }
      </div>
    }
  `,
  styles: `
    textarea { flex: 1; font: inherit; }
    select { font: inherit; padding: 5px; }
    .url { flex: 1; min-width: 180px; }
    .upload { display: inline-block; padding: 6px 12px; border-radius: 6px; border: 1px solid var(--accent); color: var(--accent); cursor: pointer; }
    .drop { display: flex; flex-wrap: wrap; gap: 10px; min-height: 60px; padding: 8px; border: 2px dashed var(--border); border-radius: 8px; }
    .drop.over { border-color: var(--accent); background: var(--highlight); }
    figure { position: relative; margin: 0; width: 200px; font-size: 12px; }
    figure img { width: 200px; height: 140px; object-fit: contain; background: var(--assistant-bg); border-radius: 6px; }
    figcaption { color: var(--muted); word-break: break-all; }
    .remove { position: absolute; top: 4px; right: 6px; }
    .run { border-top: 1px solid var(--border); margin-top: 10px; padding-top: 8px; }
    .run-head { display: flex; gap: 10px; align-items: center; }
    .grade { font-size: 12px; padding: 1px 8px; border-radius: 10px; }
    .grade.right { background: #dcfce7; color: #166534; }
    .grade.wrong { background: var(--error-bg); color: var(--error); }
    .grade.rating { background: var(--warn-bg); border: 1px solid var(--warn); }
    .thumb { height: 90px; border-radius: 4px; margin: 4px 0; }
    .example { display: flex; align-items: center; gap: 8px; margin: 4px 0; }
    .example img { height: 40px; border-radius: 4px; }
    .reply { white-space: pre-wrap; margin: 4px 0; }
    .stats { color: var(--muted); font-size: 12px; }
  `,
})
export class ImagePanel {
  private readonly api = inject(ClaudeApi);
  protected readonly maxEdge = MAX_LONG_EDGE;
  protected readonly maxTokens = MAX_IMAGE_TOKENS;
  protected readonly techniques = TECHNIQUES;
  protected readonly images = signal<LabImage[]>([]);
  protected readonly revealed = signal(new Set<number>());
  protected readonly url = signal('');
  protected readonly dragging = signal(false);
  protected readonly addError = signal('');
  protected readonly technique = signal<Technique>('simple');
  protected readonly prompt = signal(PROMPTS.simple);
  protected readonly runs = signal<Run[]>([]);
  protected readonly busy = signal(false);
  private nextId = 1;

  protected readonly totalTokens = computed(() =>
    this.images().reduce((sum, image) => sum + this.tokensOf(image), 0),
  );

  /** The compare button needs exactly one picture with a known count. */
  protected readonly oneMarblesImage = computed(() => {
    const images = this.images();
    return images.length === 1 && images[0].marbles !== undefined;
  });

  protected tokensOf(image: PreparedImage): number {
    return image.sent ? imageTokens(image.sent) : 0;
  }

  protected setTechnique(technique: Technique): void {
    this.technique.set(technique);
    this.prompt.set(PROMPTS[technique]);
  }

  protected addMarbles(): void {
    this.tryAdd(async () => {
      const count = randomCount();
      return [{ ...drawMarbles(count), name: 'marbles.png', marbles: count }];
    });
  }

  /**
   * The course's satellite photos: fetched from the app's own server and read
   * like uploads, so the larger ones are shrunk to what the model reads.
   */
  protected addProperties(): void {
    this.tryAdd(() =>
      Promise.all(
        SAMPLE_PROPERTIES.map(async (path) => {
          const response = await fetch(path);
          if (!response.ok) throw new Error(`Couldn't load ${path} (${response.status})`);
          const blob = await response.blob();
          const name = path.split('/').pop() ?? path;
          return { ...(await prepareFile(new File([blob], name, { type: blob.type }))), name };
        }),
      ),
    );
    this.setTechnique('fire');
  }

  protected addFiles(files: FileList | null): void {
    if (!files?.length) return;
    const list = [...files];
    this.tryAdd(() => Promise.all(list.map(async (file) => ({ ...(await prepareFile(file)), name: file.name }))));
  }

  protected addUrl(): void {
    const url = this.url().trim();
    if (!url) return;
    this.tryAdd(async () => {
      const image = await prepareUrl(url);
      this.url.set('');
      return [{ ...image, name: new URL(url).pathname.split('/').pop() || url }];
    });
  }

  protected drop(event: DragEvent): void {
    event.preventDefault();
    this.dragging.set(false);
    this.addFiles(event.dataTransfer?.files ?? null);
  }

  protected remove(id: number): void {
    this.images.update((images) => images.filter((image) => image.id !== id));
  }

  protected toggleReveal(id: number): void {
    this.revealed.update((ids) => {
      const next = new Set(ids);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }

  /** Sends the images, then the prompt, in one user message. */
  protected async send(): Promise<void> {
    const technique = this.technique();
    const label = labelOf(technique);
    this.busy.set(true);
    this.runs.set([]);
    if (technique === 'fire') {
      // The prompt is about one property: one request per image.
      await Promise.all(
        this.images().map((image) => this.ask(`${image.name}`, technique, this.prompt(), [image])),
      );
    } else {
      await this.ask(label, technique, this.prompt(), this.images());
    }
    this.busy.set(false);
  }

  /** The lesson's comparison: the same picture, asked three ways at once. */
  protected async compare(): Promise<void> {
    this.busy.set(true);
    this.runs.set([]);
    const ways: Technique[] = ['simple', 'steps', 'one-shot'];
    await Promise.all(
      ways.map((way) => this.ask(labelOf(way), way, PROMPTS[way], this.images())),
    );
    this.busy.set(false);
  }

  private async ask(label: string, technique: Technique, text: string, images: LabImage[]): Promise<void> {
    const content: ContentBlock[] = [];
    let example: Run['example'];
    let exampleTokens = 0;
    if (technique === 'one-shot') {
      // The example's count differs from the real one, so copying it is wrong.
      const truths = new Set(images.map((image) => image.marbles));
      let count = randomCount();
      while (truths.has(count)) count = randomCount();
      const picture = drawMarbles(count);
      example = { preview: picture.preview, marbles: count };
      exampleTokens = this.tokensOf(picture);
      content.push(imageBlock(picture), { type: 'text', text: `Example: this image has ${count} marbles.` });
    }
    content.push(...images.map(imageBlock), { type: 'text', text });

    const run: Run = {
      label,
      example,
      images: images.length + (example ? 1 : 0),
      imageTokens: exampleTokens + images.reduce((sum, image) => sum + this.tokensOf(image), 0),
      // The fire-risk rating is a number too, but there's no right answer to check it against.
      truth: images.length === 1 && technique !== 'fire' ? images[0].marbles : undefined,
      fire: technique === 'fire',
      thumbnail: technique === 'fire' && images.length === 1 ? images[0].preview : undefined,
    };
    const index = this.runs().length;
    this.runs.update((runs) => [...runs, run]);
    const update = (change: Partial<Run>) =>
      this.runs.update((runs) => runs.map((r, i) => (i === index ? { ...r, ...change } : r)));

    try {
      const response = await this.api.createMessage([{ role: 'user', content }], []);
      const reply = response.content
        .map((block) => (block.type === 'text' ? block.text : ''))
        .join('');
      update({ reply, answer: answerOf(reply), usage: response.usage });
    } catch (error) {
      update({ error: error instanceof Error ? error.message : String(error) });
    }
  }

  private async tryAdd(make: () => Promise<Omit<LabImage, 'id'>[]>): Promise<void> {
    this.addError.set('');
    try {
      const added = await make();
      this.images.update((images) => [...images, ...added.map((image) => ({ ...image, id: this.nextId++ }))]);
    } catch (error) {
      this.addError.set(error instanceof Error ? error.message : String(error));
    }
  }
}

function labelOf(technique: Technique): string {
  return TECHNIQUES.find((t) => t.value === technique)?.label ?? 'Prompt';
}

function imageBlock(image: PreparedImage): ImageBlock {
  return { type: 'image', source: image.source };
}

/** A count between 9 and 18: enough to make counting take care. */
function randomCount(): number {
  return 9 + Math.floor(Math.random() * 10);
}

/**
 * The number Claude settled on: the last "Answer: N" line, or else (for a
 * prompt like the fire-risk one, whose reply ends with the rating) a number
 * alone on the reply's last line, or the last "Rating N".
 */
export function answerOf(reply: string): number | undefined {
  const last = (pattern: RegExp) => {
    const matches = [...reply.matchAll(pattern)];
    return matches.length ? Number(matches[matches.length - 1][1]) : undefined;
  };
  return (
    last(/Answer:\s*\**\s*(\d+)/gi) ??
    last(/^\W*(\d+)\W*$(?![\s\S]*\S)/gm) ??
    last(/Rating(?:\s+of)?:?\s*\**\s*(\d+)/gi)
  );
}
