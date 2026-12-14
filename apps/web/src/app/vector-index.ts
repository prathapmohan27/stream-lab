/**
 * A vector store, the course's VectorIndex: it keeps each chunk's embedding
 * next to the chunk itself, because a search has to give back text, not
 * numbers. Searching embeds nothing; it compares the question's embedding
 * with every stored one and returns the closest.
 */
export interface SearchResult<T> {
  document: T;
  /** Cosine distance: 0 is the same direction, lower is more similar. */
  distance: number;
}

export class VectorIndex<T = { content: string }> {
  private readonly vectors: number[][] = [];
  private readonly documents: T[] = [];

  get size(): number {
    return this.vectors.length;
  }

  /** Stores an embedding with the document it came from. */
  addVector(vector: number[], document: T): void {
    if (vector.length === 0) throw new Error('An embedding needs at least one number');
    if (this.vectors.length && vector.length !== this.vectors[0].length) {
      throw new Error(
        `Embedding has ${vector.length} numbers, the index holds ${this.vectors[0].length}`,
      );
    }
    this.vectors.push(vector);
    this.documents.push(document);
  }

  /** The k stored documents closest to the query, closest first. */
  search(query: number[], k = 1): SearchResult<T>[] {
    if (this.vectors.length && query.length !== this.vectors[0].length) {
      throw new Error(
        `Query has ${query.length} numbers, the index holds ${this.vectors[0].length}`,
      );
    }
    return this.vectors
      .map((vector, i) => ({ document: this.documents[i], distance: cosineDistance(query, vector) }))
      .sort((a, b) => a.distance - b.distance)
      .slice(0, Math.max(0, k));
  }
}

/**
 * 1 minus the cosine of the angle between two vectors: 0 when they point the
 * same way, 1 when unrelated, 2 when opposite. Only the direction counts, not
 * the length.
 */
export function cosineDistance(a: number[], b: number[]): number {
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  if (normA === 0 || normB === 0) return 1;
  return 1 - dot / Math.sqrt(normA * normB);
}
