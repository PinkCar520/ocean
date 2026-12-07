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
