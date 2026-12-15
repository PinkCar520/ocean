import { RAGService } from '../src/rag/rag.service';

describe('RAG actual AI SDK embedding wire', () => {
  const originalFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = originalFetch; });

  it('sends configured model, dimensions and dedicated credential to the embedding endpoint', async () => {
    const requests: Request[] = [];
    globalThis.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = new Request(input, init);
      requests.push(req);
      return new Response(JSON.stringify({ object: 'list', model: 'fixture-model',
        data: [{ object: 'embedding', index: 0, embedding: Array(1536).fill(0.1) }],
        usage: { prompt_tokens: 1, total_tokens: 1 } }), {
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof fetch;
    const config = { get: (key: string) => ({
      RAG_EMBEDDING_API_BASE: 'https://embedding.invalid/v1',
      RAG_EMBEDDING_API_KEY: 'dedicated-key',
      RAG_EMBEDDING_MODEL: 'fixture-model',
      DASHSCOPE_API_KEY: 'unrelated',
    } as Record<string, string>)[key] };
    const prisma = { $queryRawUnsafe: jest.fn().mockResolvedValue([]) };
    const service = new RAGService(prisma as never, config as never, {} as never);
    await expect(service.searchSimilarity('query', 5, 'owner')).resolves.toEqual([]);
    expect(requests).toHaveLength(1);
    expect(requests[0].url).toBe('https://embedding.invalid/v1/embeddings');
    expect(requests[0].headers.get('authorization')).toBe('Bearer dedicated-key');
    expect(requests[0].redirect).toBe('error');
    expect(await requests[0].json()).toMatchObject({ model: 'fixture-model', input: ['query'], dimensions: 1536 });
    expect(prisma.$queryRawUnsafe).toHaveBeenCalledWith(expect.any(String), JSON.stringify(Array(1536).fill(0.1)), 'query', 5, 'owner');
  });
});
