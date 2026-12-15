/**
 * Images for Claude: what the course's "Image support" lesson needs in the
 * browser. Images go in a user message as image blocks, base64-encoded or as
 * a URL.
 */

/** The media types the API takes. An animated GIF is read from its first frame. */
export const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'] as const;
export type ImageMediaType = (typeof IMAGE_TYPES)[number];

/** The most an image may be, base64-encoded. */
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

/**
 * Claude Haiku 4.5 (this app's model) reads images up to 1,568 px on the long
 * edge and 1,568 visual tokens; the API shrinks a larger one first. Claude
 * 4.7 and later go up to 2,576 px and 4,784 tokens.
 */
export const MAX_LONG_EDGE = 1568;
export const MAX_IMAGE_TOKENS = 1568;

export type ImageSource =
  | { type: 'base64'; media_type: ImageMediaType; data: string }
  | { type: 'url'; url: string };

export interface ImageBlock {
  type: 'image';
  source: ImageSource;
}

export interface Size {
  width: number;
  height: number;
}

/** Each 28×28 px patch of an image is one visual token. */
export function imageTokens({ width, height }: Size): number {
  return Math.ceil(width / 28) * Math.ceil(height / 28);
}

/**
 * The size an image is sent at: as it is when the model would read it as it
 * is, or shrunk (keeping its shape) until it fits the long edge and the token
 * limit. Shrinking here sends fewer bytes for the same result.
 */
export function fitForModel(size: Size): Size {
  let scale = Math.min(1, MAX_LONG_EDGE / Math.max(size.width, size.height));
  const at = (s: number): Size => ({
    width: Math.max(1, Math.round(size.width * s)),
    height: Math.max(1, Math.round(size.height * s)),
  });
  // Rounding up to whole patches makes the token count step, so shrink a
  // little at a time once the first guess is close.
  while (imageTokens(at(scale)) > MAX_IMAGE_TOKENS) {
    scale *= Math.min(0.99, Math.sqrt(MAX_IMAGE_TOKENS / imageTokens(at(scale))));
  }
  return at(scale);
}

/** An image ready to send, with what the panel shows about it. */
export interface PreparedImage {
  source: ImageSource;
  /** What to show: a data URL, or the image's own URL. */
  preview: string;
  /** Its size as given, when known (a URL image may not load in the browser). */
  original?: Size;
  /** Its size as sent. Claude may shrink a URL image itself. */
  sent?: Size;
  /** Bytes of base64 sent; a URL image costs only its URL. */
  base64Bytes?: number;
}

/**
 * Reads a file into a base64 image block. A file that is already small enough
 * goes as is; a larger one is drawn smaller on a canvas and re-encoded (JPEG
 * stays JPEG, anything else becomes PNG).
 */
export async function prepareFile(file: File): Promise<PreparedImage> {
  if (!(IMAGE_TYPES as readonly string[]).includes(file.type)) {
    throw new Error(`${file.name}: ${file.type || 'unknown type'} isn't an image type Claude reads (JPEG, PNG, GIF, WebP)`);
  }
  const url = URL.createObjectURL(file);
  try {
    const img = await loadImage(url);
    const original = { width: img.naturalWidth, height: img.naturalHeight };
    const sent = fitForModel(original);
    const dataUrl =
      sent.width === original.width && sent.height === original.height
        ? await readAsDataUrl(file)
        : drawToDataUrl(img, sent, file.type === 'image/jpeg' ? 'image/jpeg' : 'image/png');
    return { ...fromDataUrl(dataUrl), original, sent };
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * A URL image block: the API downloads the image itself, so the URL must be
 * public. Its size is read here only to estimate tokens; that fails quietly if
 * the browser can't load it.
 */
export async function prepareUrl(url: string): Promise<PreparedImage> {
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('The URL must start with https:// or http://');
  }
  const prepared: PreparedImage = { source: { type: 'url', url }, preview: url };
  try {
    const img = await loadImage(url);
    const original = { width: img.naturalWidth, height: img.naturalHeight };
    return { ...prepared, original, sent: fitForModel(original) };
  } catch {
    return prepared;
  }
}

/** A base64 image block from a data URL, like a canvas gives. */
export function fromDataUrl(dataUrl: string): PreparedImage {
  const match = /^data:([^;]+);base64,(.*)$/.exec(dataUrl);
  if (!match) throw new Error('Not a base64 data URL');
  const [, mediaType, data] = match;
  if (!(IMAGE_TYPES as readonly string[]).includes(mediaType)) {
    throw new Error(`${mediaType} isn't an image type Claude reads`);
  }
  if (data.length > MAX_IMAGE_BYTES) {
    throw new Error(`The image is ${(data.length / 1024 / 1024).toFixed(1)} MB as base64; the limit is 10 MB`);
  }
  return {
    source: { type: 'base64', media_type: mediaType as ImageMediaType, data },
    preview: dataUrl,
    base64Bytes: data.length,
  };
}

const MARBLE_COLORS = ['#2563eb', '#dc2626', '#16a34a', '#ca8a04', '#9333ea', '#0891b2', '#ea580c', '#db2777'];

/**
 * Draws `count` marbles on a cloth, some touching, for the lesson's counting
 * demo: we know the true count, so each prompt's answer can be checked.
 * Returns a PNG, already small enough to go as is.
 */
export function drawMarbles(count: number, size: Size = { width: 900, height: 600 }): PreparedImage {
  const canvas = document.createElement('canvas');
  canvas.width = size.width;
  canvas.height = size.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('This browser has no 2D canvas');

  ctx.fillStyle = '#d6cfc4';
  ctx.fillRect(0, 0, size.width, size.height);
  // A little cloth texture, so the background isn't perfectly flat.
  for (let i = 0; i < 3000; i++) {
    ctx.fillStyle = `rgba(0,0,0,${Math.random() * 0.05})`;
    ctx.fillRect(Math.random() * size.width, Math.random() * size.height, 2, 2);
  }

  const placed: { x: number; y: number; r: number }[] = [];
  // Marbles crowd into the middle, where they're harder to tell apart.
  const cx = size.width / 2;
  const cy = size.height / 2;
  for (let tries = 0; placed.length < count && tries < 20000; tries++) {
    const r = 24 + Math.random() * 14;
    const spread = 0.25 + 0.5 * (tries / 20000) + placed.length / (count * 3);
    const x = cx + (Math.random() - 0.5) * size.width * spread;
    const y = cy + (Math.random() - 0.5) * size.height * spread;
    if (x - r < 4 || y - r < 4 || x + r > size.width - 4 || y + r > size.height - 4) continue;
    // They may touch, but never cover each other.
    if (placed.some((m) => Math.hypot(m.x - x, m.y - y) < (m.r + r) * 0.97)) continue;
    placed.push({ x, y, r });
  }
  if (placed.length < count) throw new Error(`Only room for ${placed.length} marbles`);

  for (const { x, y, r } of placed) {
    const color = MARBLE_COLORS[Math.floor(Math.random() * MARBLE_COLORS.length)];
    ctx.fillStyle = 'rgba(0,0,0,0.18)';
    ctx.beginPath();
    ctx.ellipse(x + r * 0.25, y + r * 0.3, r, r * 0.9, 0, 0, Math.PI * 2);
    ctx.fill();
    const glass = ctx.createRadialGradient(x - r * 0.35, y - r * 0.35, r * 0.1, x, y, r);
    glass.addColorStop(0, '#ffffff');
    glass.addColorStop(0.25, color);
    glass.addColorStop(1, '#111827');
    ctx.fillStyle = glass;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }
  return { ...fromDataUrl(canvas.toDataURL('image/png')), original: size, sent: size };
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Couldn't load ${src.slice(0, 80)}`));
    img.src = src;
  });
}

export function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

function drawToDataUrl(img: HTMLImageElement, size: Size, type: 'image/jpeg' | 'image/png'): string {
  const canvas = document.createElement('canvas');
  canvas.width = size.width;
  canvas.height = size.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('This browser has no 2D canvas');
  ctx.drawImage(img, 0, 0, size.width, size.height);
  return canvas.toDataURL(type, 0.9);
}
