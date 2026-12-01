/**
 * The seam for vector search.
 *
 * The plugin is lexical-only by default: BM25 over an FTS5 index finds the
 * facts that share *words* with the query. Vector search finds the facts that
 * share *meaning*, which is why upstream marks it experimental and keeps it
 * off by default — it needs an embedding function, and an embedding function
 * needs a model.
 *
 * This module defines what that looks like without deciding who supplies the
 * model. The host injects an {@link EmbedText}; the store of vectors is a
 * {@link VectorIndex}. With neither, the plugin behaves exactly as it did
 * before: lexical only.
 */

/** Turns text into a vector. Injected by the host. */
export type EmbedText = (text: string) => Promise<number[]>;

/** A store of vectors that can be queried by similarity. */
export interface VectorIndex {
  /** The ids the index knows about. */
  readonly ids: readonly string[];
  /** The ids most similar to `vector`, best first. */
  query(vector: number[], limit: number): Promise<string[]>;
}

/**
 * A vector index backed by an in-memory map.
 *
 * It is the smallest thing that satisfies the contract, which makes it
 * useful in tests and as a placeholder while the real index is being built.
 */
export function createInMemoryVectorIndex(): VectorIndex & {
  /** Store or replace the vector of one id. */
  set(id: string, vector: number[]): void;
} {
  const vectors = new Map<string, number[]>();

  return {
    get ids(): readonly string[] {
      return [...vectors.keys()];
    },
    set(id: string, vector: number[]): void {
      vectors.set(id, [...vector]);
    },
    async query(vector: number[], limit: number): Promise<string[]> {
      return rankBySimilarity(vectors, vector, limit).map((entry) => entry.id);
    },
  };
}

/**
 * Cosine similarity between two vectors.
 *
 * Vectors of different lengths score 0 rather than throwing: a vector from a
 * different embedding model is not comparable, and a store that mixes models
 * should degrade to "no match" instead of crashing the query.
 */
export function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length === 0 || b.length === 0 || a.length !== b.length) {
    return 0;
  }

  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let index = 0; index < a.length; index += 1) {
    const left = a[index] ?? 0;
    const right = b[index] ?? 0;
    dot += left * right;
    normA += left * left;
    normB += right * right;
  }

  if (normA === 0 || normB === 0) {
    return 0;
  }
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

/** Rank the vectors of a map by their similarity to a query vector. */
function rankBySimilarity(
  vectors: Map<string, number[]>,
  query: number[],
  limit: number,
): { id: string; score: number }[] {
  const scored: { id: string; score: number }[] = [];
  for (const [id, vector] of vectors) {
    if (vector.length !== query.length) {
      // A vector from a different model cannot be compared; skipping it is
      // better than scoring it zero and pretending it was a weak match.
      continue;
    }
    const score = cosineSimilarity(query, vector);
    if (score > 0) {
      scored.push({ id, score });
    }
  }
  scored.sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return scored.slice(0, Math.max(0, limit));
}

/**
 * The candidate ids a vector search contributes.
 *
 * Returns an empty list when the embedding fails, so the caller can call it
 * unconditionally and simply get no extra candidates.
 */
export async function vectorCandidates(
  query: string,
  options: { embed: EmbedText; index: VectorIndex; limit: number },
): Promise<string[]> {
  try {
    const vector = await options.embed(query);
    if (!Array.isArray(vector) || vector.length === 0) {
      return [];
    }
    return await options.index.query(vector, options.limit);
  } catch {
    // A failing embedding must not take the whole recall down: lexical search
    // is still available.
    return [];
  }
}
