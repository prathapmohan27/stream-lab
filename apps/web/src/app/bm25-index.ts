/**
 * Lexical search with BM25 ("Best Match 25"), the course's BM25Index. Where
 * semantic search matches meaning, BM25 matches the words themselves, which
 * is what an exact term like an incident ID needs. It scores a document by
 * the query terms it contains, weighting each term by how rare it is across
 * all documents: "a" is everywhere and counts for almost nothing, an ID that
 * appears in one or two chunks counts for a lot.
 */
export interface Bm25Result<T> {
  document: T;
  /** BM25 relevance: 0 means no query term appears, higher is better. */
  score: number;
}

/** How much one query term adds to one document's score. */
export interface TermMatch {
  term: string;
  /** Times the term appears in the document. */
  count: number;
  idf: number;
  score: number;
}

/**
 * Lowercase words, keeping hyphens and dots inside a word so that IDs like
 * "INC-2023-Q4-011" or "3.5" stay one term.
 */
export function tokenize(text: string): string[] {
  return text.toLowerCase().match(/[a-z0-9]+(?:[-.][a-z0-9]+)*/g) ?? [];
}

export class Bm25Index<T = { content: string }> {
  private readonly documents: T[] = [];
  private readonly termCounts: Map<string, number>[] = [];
  private readonly lengths: number[] = [];
  /** How many documents contain each term. */
  private readonly documentFrequency = new Map<string, number>();

  /**
   * k1 limits how much repeating a term keeps adding; b how much a long
   * document is held back. 1.5 and 0.75 are the usual values.
   */
  constructor(
    private readonly k1 = 1.5,
    private readonly b = 0.75,
    private readonly textOf: (document: T) => string = (d) =>
      (d as unknown as { content: string }).content,
  ) {}

  get size(): number {
    return this.documents.length;
  }

  /** Adds several documents: what the Retriever calls. */
  addDocuments(documents: T[]): void {
    for (const document of documents) this.addDocument(document);
  }

  addDocument(document: T): void {
    const terms = tokenize(this.textOf(document));
    const counts = new Map<string, number>();
    for (const term of terms) counts.set(term, (counts.get(term) ?? 0) + 1);
    for (const term of counts.keys()) {
      this.documentFrequency.set(term, (this.documentFrequency.get(term) ?? 0) + 1);
    }
    this.documents.push(document);
    this.termCounts.push(counts);
    this.lengths.push(terms.length);
  }

  /**
   * How rare a term is: high when few documents contain it, near 0 when
   * almost all do. Never negative.
   */
  idf(term: string): number {
    const n = this.documentFrequency.get(term) ?? 0;
    return Math.log((this.documents.length - n + 0.5) / (n + 0.5) + 1);
  }

  /** What each query term adds to document `i`'s score. */
  explain(query: string, i: number): TermMatch[] {
    const counts = this.termCounts[i];
    const average = this.lengths.reduce((sum, l) => sum + l, 0) / (this.lengths.length || 1);
    const lengthNorm = 1 - this.b + (this.b * this.lengths[i]) / (average || 1);
    return [...new Set(tokenize(query))].map((term) => {
      const count = counts.get(term) ?? 0;
      const idf = this.idf(term);
      const score = count ? (idf * count * (this.k1 + 1)) / (count + this.k1 * lengthNorm) : 0;
      return { term, count, idf, score };
    });
  }

  /**
   * The k documents that score highest, best first. A document with none of
   * the query's terms scores 0 and is left out: it is no lexical match.
   */
  search(query: string, k = 1): Bm25Result<T>[] {
    return this.documents
      .map((document, i) => ({
        document,
        score: this.explain(query, i).reduce((sum, m) => sum + m.score, 0),
      }))
      .filter((r) => r.score > 0)
      .sort((x, y) => y.score - x.score)
      .slice(0, Math.max(0, k));
  }
}
