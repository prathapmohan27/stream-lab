/**
 * A multi-index RAG pipeline, the course's Retriever: one question goes to
 * several search indexes (semantic and lexical here), and their rankings are
 * merged into one with reciprocal rank fusion. Each index finds what the
 * other misses: meaning for one, exact terms like an incident ID for the
 * other.
 */
import { VectorIndex } from './vector-index';

/**
 * What the Retriever needs from an index: a way to add documents and a way
 * to search them by text, best first. Any index with these two can join,
 * whether it embeds, counts words or does something else. Either may be
 * async, since embedding calls an API.
 */
export interface SearchIndex<T> {
  readonly size: number;
  addDocuments(documents: T[]): void | Promise<void>;
  search(query: string, k: number): { document: T }[] | Promise<{ document: T }[]>;
}

export interface FusedResult<T> {
  document: T;
  /** Reciprocal rank fusion score: higher is better. */
  score: number;
  /** The document's 1-based rank in each index, null where it wasn't found. */
  ranks: (number | null)[];
}

export type Embed = (texts: string[], inputType: 'query' | 'document') => Promise<number[][]>;

/**
 * VectorIndex behind the SearchIndex interface: it embeds documents (as
 * "document") when they are added and the question (as "query") when it
 * searches, so the Retriever can hand it text like any other index.
 */
export class SemanticIndex<T = { content: string }> implements SearchIndex<T> {
  private readonly vectors = new VectorIndex<T>();

  constructor(
    private readonly embed: Embed,
    private readonly textOf: (document: T) => string = (d) =>
      (d as unknown as { content: string }).content,
  ) {}

  get size(): number {
    return this.vectors.size;
  }

  /** All documents in one embedding request. */
  async addDocuments(documents: T[]): Promise<void> {
    if (!documents.length) return;
    const embeddings = await this.embed(documents.map(this.textOf), 'document');
    embeddings.forEach((embedding, i) => this.vectors.addVector(embedding, documents[i]));
  }

  async search(query: string, k: number) {
    const [embedding] = await this.embed([query], 'query');
    return this.vectors.search(embedding, k);
  }
}

/**
 * Reciprocal rank fusion: each ranking a document appears in adds
 * 1 / (kRrf + rank), rank counted from 1. Only ranks count, not scores, so
 * rankings whose scores mean different things (a distance, a BM25 score)
 * can be merged. kRrf is usually 60; a small one, like the course's
 * example of 1, lets the top places count for much more.
 */
export function reciprocalRankFusion<T>(rankings: { document: T }[][], kRrf = 60): FusedResult<T>[] {
  const fused = new Map<T, FusedResult<T>>();
  rankings.forEach((ranking, index) => {
    ranking.forEach(({ document }, position) => {
      let entry = fused.get(document);
      if (!entry) {
        entry = { document, score: 0, ranks: rankings.map(() => null) };
        fused.set(document, entry);
      }
      entry.ranks[index] = position + 1;
      entry.score += 1 / (kRrf + position + 1);
    });
  });
  return [...fused.values()].sort((a, b) => b.score - a.score);
}

export class Retriever<T = { content: string }> {
  readonly indexes: SearchIndex<T>[];

  constructor(...indexes: SearchIndex<T>[]) {
    if (indexes.length === 0) throw new Error('At least one index must be provided');
    this.indexes = indexes;
  }

  /** Adds the same documents to every index. */
  async addDocuments(documents: T[]): Promise<void> {
    await Promise.all(this.indexes.map((index) => index.addDocuments(documents)));
  }

  addDocument(document: T): Promise<void> {
    return this.addDocuments([document]);
  }

  /**
   * Searches every index for its full ranking, so a document low in one and
   * high in another still gets both, then keeps the k best after fusion.
   * Fusion matches documents by identity: add the same objects to each index.
   */
  async search(query: string, k = 1, kRrf = 60): Promise<FusedResult<T>[]> {
    const { all } = await this.searchEach(query, kRrf);
    return all.slice(0, Math.max(0, k));
  }

  /** The fused ranking in full, with each index's own ranking. */
  async searchEach(
    query: string,
    kRrf = 60,
  ): Promise<{ perIndex: { document: T }[][]; all: FusedResult<T>[] }> {
    const perIndex = await Promise.all(this.indexes.map((index) => index.search(query, index.size)));
    return { perIndex, all: reciprocalRankFusion(perIndex, kRrf) };
  }
}
