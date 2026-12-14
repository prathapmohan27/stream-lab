/**
 * Text chunking, the first step of RAG (retrieval augmented generation):
 * split a document into pieces, later find the pieces that match a question,
 * and put only those in the prompt. How the text is split decides what can be
 * found: a chunk that mixes topics, or loses its heading, brings the wrong
 * context along.
 */

/**
 * A fictional annual report, in the spirit of the course's report.md. "Bug"
 * means a pathogen in one section and a software defect in another, so a
 * question about software bugs can pull in a medical chunk. Incident
 * INC-2023-Q4-011 appears in two sections, for the BM25 lesson's exact-term
 * search.
 */
export const SAMPLE_REPORT = `# Northwind Labs Annual Report

Northwind Labs had a strong year across research and engineering. This report summarizes the work of each division.

## Section 1: Medical Research

The infectious disease team identified a new bacterial strain, XDR-47, in samples from three hospitals. Researchers described it as a bug that had never been seen before. Dr. Lin's group showed that it resists most common antibiotics. Early trials of a combination therapy cut infection times by 40%. The team expects to publish its findings in the spring.

## Section 2: Software Engineering

The platform team fixed 312 bugs this year, down from 451 the year before. Most of them were found by the new automated test suite. Release cycles shrank from six weeks to two. The team also moved the billing service to a new database with no downtime. Customer-reported crashes fell by half. After incident INC-2023-Q4-011, the team added a check that blocks a release when its login tests fail.

## Section 3: Financial Overview

Revenue grew 18% to $42.7 million. Research spending rose to $9.1 million, mostly for the new lab in Austin. Operating costs stayed flat thanks to the cloud migration. The board approved a 5% raise for all staff.

## Section 4: Cybersecurity

In November the security team handled incident INC-2023-Q4-011: an expired certificate let a misconfigured login server accept stale sessions for six hours. No customer data was exposed. The team rotated every certificate, revoked the affected sessions and now alerts two weeks before any certificate expires.

## Section 5: Outlook

Next year the company plans to open a second research site and hire 40 engineers. The medical team will begin phase II trials of the XDR-47 therapy. Engineering will focus on reliability, e.g. faster rollbacks and better alerting.
`;

/**
 * Size-based chunking: windows of `chunkSize` characters, each starting
 * `chunkOverlap` characters before the previous one ended. Works on any text,
 * code included, but cuts through words and sentences; the overlap gives each
 * chunk some of its neighbours' context back.
 */
export function chunkByChar(text: string, chunkSize = 150, chunkOverlap = 20): string[] {
  if (!Number.isInteger(chunkSize) || chunkSize < 1) {
    throw new Error('chunk size must be a whole number above 0');
  }
  if (!Number.isInteger(chunkOverlap) || chunkOverlap < 0 || chunkOverlap >= chunkSize) {
    // An overlap as big as the chunk would never move forward.
    throw new Error('overlap must be a whole number from 0 to chunk size - 1');
  }
  const chunks: string[] = [];
  let start = 0;
  while (start < text.length) {
    const end = Math.min(start + chunkSize, text.length);
    chunks.push(text.slice(start, end));
    start = end < text.length ? end - chunkOverlap : text.length;
  }
  return chunks;
}

/**
 * Structure-based chunking: one chunk per Markdown "## " section. The
 * cleanest chunks, each a whole section, but only for documents with
 * reliable headings. The course splits on "\n## ", which drops the "## "
 * marker; splitting just before it keeps each heading with its section.
 */
export function chunkBySection(text: string): string[] {
  return text
    .split(/\n(?=## )/)
    .map((chunk) => chunk.trim())
    .filter(Boolean);
}

/**
 * The course's sentence splitter: whitespace after ".", "!" or "?". A
 * heuristic: it also splits after abbreviations like "Dr." and "e.g.".
 */
export function splitSentences(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+/)
    .map((sentence) => sentence.trim())
    .filter(Boolean);
}

/**
 * Sentence-based chunking: groups of up to `maxSentences` sentences, each
 * repeating the last `overlap` sentences of the one before. A middle ground:
 * no cut words, and no need for headings.
 */
export function chunkBySentence(text: string, maxSentences = 5, overlap = 1): string[] {
  if (!Number.isInteger(maxSentences) || maxSentences < 1) {
    throw new Error('sentences per chunk must be a whole number above 0');
  }
  if (!Number.isInteger(overlap) || overlap < 0 || overlap >= maxSentences) {
    throw new Error('overlap must be a whole number from 0 to sentences per chunk - 1');
  }
  const sentences = splitSentences(text);
  const chunks: string[] = [];
  for (let start = 0; start < sentences.length; start += maxSentences - overlap) {
    chunks.push(sentences.slice(start, start + maxSentences).join(' '));
    // The last group already reached the end: don't repeat its overlap alone.
    if (start + maxSentences >= sentences.length) break;
  }
  return chunks;
}

/**
 * How many characters at the start of `chunk` repeat the end of `previous`:
 * the overlap the panel highlights.
 */
export function sharedPrefixLength(previous: string, chunk: string): number {
  for (let length = Math.min(previous.length, chunk.length); length > 0; length--) {
    if (previous.endsWith(chunk.slice(0, length))) return length;
  }
  return 0;
}
