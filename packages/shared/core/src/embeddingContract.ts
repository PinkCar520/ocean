/** The current persisted document and skill indexes use pgvector(1536).
 * Validate at each provider boundary; different models may have different vector spaces. */
export const PERSISTED_EMBEDDING_DIMENSIONS = 1536;

export function validatePersistedEmbedding(value: unknown): number[] {
  if (!Array.isArray(value) || value.length !== PERSISTED_EMBEDDING_DIMENSIONS) {
    throw new Error('Embedding dimension mismatch: expected 1536.');
  }
  for (const component of value) {
    if (typeof component !== 'number' || !Number.isFinite(component) || !Number.isFinite(Math.fround(component))) {
      throw new Error('Embedding contains an invalid numeric component.');
    }
  }
  return value;
}

export function validatePersistedEmbeddingBatch(value: unknown, expectedCount: number): number[][] {
  if (!Array.isArray(value) || value.length !== expectedCount) {
    throw new Error('Embedding batch cardinality mismatch.');
  }
  return Array.from(value, validatePersistedEmbedding);
}

/** A separately bound port for each persisted index's vector space.
 * Shape compatibility does not grant permission to substitute a different model. */
export interface EmbeddingProviderPort {
  embed(text: string, signal: AbortSignal): Promise<number[]>;
}
export interface BatchEmbeddingProviderPort extends EmbeddingProviderPort {
  embedMany(texts: readonly string[], signal: AbortSignal): Promise<number[][]>;
}
type SingleEmbeddingRequest = (text: string, signal: AbortSignal) => Promise<unknown>;
type BatchEmbeddingRequest = (texts: readonly string[], signal: AbortSignal) => Promise<unknown>;

/** Validate and cancel at the provider boundary, before a consumer can persist
 * or query an invalid vector. Transport/configuration remain host-owned. */
export function bindPersistedEmbedding(request: SingleEmbeddingRequest): EmbeddingProviderPort {
  return {
    async embed(text, signal) {
      signal.throwIfAborted();
      const value = await request(text, signal);
      signal.throwIfAborted();
      return validatePersistedEmbedding(value);
    },
  };
}

export function bindPersistedEmbeddingBatch(single: SingleEmbeddingRequest, batch: BatchEmbeddingRequest): BatchEmbeddingProviderPort {
  return {
    ...bindPersistedEmbedding(single),
    async embedMany(texts, signal) {
      signal.throwIfAborted();
      if (!texts.length) return [];
      const expectedCount = texts.length;
      const value = await batch([...texts], signal);
      signal.throwIfAborted();
      return validatePersistedEmbeddingBatch(value, expectedCount);
    },
  };
}
