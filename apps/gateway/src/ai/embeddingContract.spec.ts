import { bindPersistedEmbedding, bindPersistedEmbeddingBatch } from '@ocean/core';

const vector = () => Array(1536).fill(0.1);

describe('D01 persisted embedding port', () => {
  it('binds single and batch operations to one validated vector boundary', async () => {
    const single = jest.fn().mockResolvedValue(vector());
    const batch = jest.fn().mockResolvedValue([vector(), vector()]);
    const port = bindPersistedEmbeddingBatch(single, batch);
    const signal = new AbortController().signal;
    await expect(port.embed('query', signal)).resolves.toEqual(vector());
    await expect(port.embedMany(['a','b'], signal)).resolves.toEqual([vector(),vector()]);
    expect(single).toHaveBeenCalledWith('query', signal);
    expect(batch).toHaveBeenCalledWith(['a','b'], signal);
    batch.mockResolvedValueOnce([vector()]);
    await expect(port.embedMany(['a','b'], signal)).rejects.toThrow('cardinality mismatch');
    single.mockResolvedValueOnce([0.1]);
    await expect(port.embed('query', signal)).rejects.toThrow('dimension mismatch');
    await expect(port.embedMany([], signal)).resolves.toEqual([]);
    expect(batch).toHaveBeenCalledTimes(2);
  });

  it('checks cancellation before and after transport and does not publish a stale vector', async () => {
    const owner = new AbortController();
    const request = jest.fn(async () => { owner.abort(); return vector(); });
    const port = bindPersistedEmbedding(request);
    await expect(port.embed('query', owner.signal)).rejects.toMatchObject({ name: 'AbortError' });
    await expect(port.embed('query', owner.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('does not publish a stale batch if transport ignored cancellation', async () => {
    const owner = new AbortController();
    const batch = jest.fn(async () => { owner.abort(); return [vector()]; });
    const port = bindPersistedEmbeddingBatch(async () => vector(), batch);
    await expect(port.embedMany(['query'], owner.signal)).rejects.toMatchObject({ name: 'AbortError' });
    await expect(port.embedMany(['query'], owner.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(batch).toHaveBeenCalledTimes(1);
  });
});
