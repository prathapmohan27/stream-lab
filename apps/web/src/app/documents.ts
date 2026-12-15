import { readAsDataUrl } from './images';

/**
 * PDFs for Claude: what the course's "PDF support" lesson needs in the
 * browser. A PDF goes in a user message as a document block, much like an
 * image: base64-encoded with media_type application/pdf, or as a URL.
 */

export type DocumentSource =
  | { type: 'base64'; media_type: 'application/pdf'; data: string }
  | { type: 'url'; url: string }
  /** Plain text: citations then point at character positions, not pages. */
  | { type: 'text'; media_type: 'text/plain'; data: string };

export interface DocumentBlock {
  type: 'document';
  source: DocumentSource;
  /** A name for the document, which citations repeat as document_title. */
  title?: string;
  /** With enabled, Claude's answer says which passage backs each claim. */
  citations?: { enabled: boolean };
}

/**
 * The most this app sends as base64. The API takes requests up to 128 MB,
 * but the backend's JSON body limit is 32 MB.
 */
export const MAX_PDF_BASE64_BYTES = 30 * 1024 * 1024;

/** On a model with under 1M tokens of context, like Claude Haiku 4.5. */
export const MAX_PDF_PAGES = 100;

/** A PDF ready to send, with what the panel shows about it. */
export interface PreparedDocument {
  name: string;
  source: DocumentSource;
  /** Where to open it: an object URL, or the PDF's own URL. */
  href: string;
  /** The file's size, when we have the file. */
  bytes?: number;
  /** Pages, when the file says (see pageCount). */
  pages?: number;
}

/** Reads a PDF file into a base64 document block. */
export async function prepareDocument(file: File, href?: string): Promise<PreparedDocument> {
  const isPdf = file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
  if (!isPdf) throw new Error(`${file.name} isn't a PDF`);
  const buffer = await file.arrayBuffer();
  if (new TextDecoder('latin1').decode(buffer.slice(0, 5)) !== '%PDF-') {
    throw new Error(`${file.name} doesn't start like a PDF`);
  }
  const dataUrl = await readAsDataUrl(file);
  const data = dataUrl.slice(dataUrl.indexOf(',') + 1);
  if (data.length > MAX_PDF_BASE64_BYTES) {
    throw new Error(`${file.name} is ${(data.length / 1024 / 1024).toFixed(1)} MB as base64; this app sends at most 30 MB`);
  }
  const pages = pageCount(buffer);
  if (pages !== undefined && pages > MAX_PDF_PAGES) {
    throw new Error(`${file.name} has ${pages} pages; this model reads at most ${MAX_PDF_PAGES} in one request`);
  }
  return {
    name: file.name,
    source: { type: 'base64', media_type: 'application/pdf', data },
    href: href ?? URL.createObjectURL(file),
    bytes: file.size,
    pages,
  };
}

/** A URL document block: the API downloads the PDF itself, so it must be public. */
export function documentFromUrl(url: string): PreparedDocument {
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('The URL must start with https:// or http://');
  }
  return { name: parsed.pathname.split('/').pop() || url, source: { type: 'url', url }, href: url };
}

/**
 * The page count from the PDF's page tree: the /Count next to /Type /Pages.
 * PDFs that compress their objects hide it, and then this gives undefined.
 */
export function pageCount(buffer: ArrayBuffer): number | undefined {
  const text = new TextDecoder('latin1').decode(buffer);
  let pages: number | undefined;
  for (const match of text.matchAll(/\/Type\s*\/Pages\b/g)) {
    const around = text.slice(Math.max(0, match.index - 300), match.index + 300);
    for (const count of around.matchAll(/\/Count\s+(\d+)/g)) {
      pages = Math.max(pages ?? 0, Number(count[1]));
    }
  }
  return pages;
}
