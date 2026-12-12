jest.mock('ai', () => ({ embed: jest.fn(), embedMany: jest.fn(), generateText: jest.fn() }));
jest.mock('@ai-sdk/openai', () => ({ createOpenAI: jest.fn(() => ({ embedding: jest.fn(), chat: jest.fn() })) }));
import { embed, embedMany, generateText } from 'ai';
import { RAGService } from './rag.service';

function fixture(model = 'text-embedding-v4', overrides: Record<string, string> = {}) {
  const prisma = {
    document: { create: jest.fn().mockResolvedValue({ id: 'doc' }), findUnique: jest.fn().mockResolvedValue({ title: 'fixture' }), update: jest.fn().mockResolvedValue({}) },
    $executeRawUnsafe: jest.fn().mockResolvedValue(1),
    $queryRawUnsafe: jest.fn().mockResolvedValue([]),
  };
  const config = { get: jest.fn((key: string) => Object.hasOwn(overrides, key) ? overrides[key] : key === 'RAG_EMBEDDING_API_KEY' ? 'test-key' : key === 'RAG_EMBEDDING_MODEL' ? model : undefined) };
  const service = new RAGService(prisma as never, config as never, { mask: (value: string) => value } as never);
  (generateText as jest.Mock).mockResolvedValue({ text: 'context' });
  return { service, prisma };
}
const vector = () => Array(1536).fill(0.1);

beforeEach(() => jest.clearAllMocks());

it('rejects invalid batch cardinality without writing any vector; indexes source text', async () => {
  const { service, prisma } = fixture();
  (embedMany as jest.Mock).mockResolvedValueOnce({ embeddings: [vector()] });
  await expect(service.indexDocument('fixture', 'x'.repeat(801))).resolves.toBe('doc');
  expect(prisma.$executeRawUnsafe).toHaveBeenCalledTimes(2);
  for (const call of prisma.$executeRawUnsafe.mock.calls) expect(call[5]).toBeNull();
  expect(prisma.document.update).toHaveBeenCalledWith({ where: { id: 'doc' }, data: { status: 'indexed' } });
});

it('discards all vectors when a later batch contains invalid components', async () => {
  const { service, prisma } = fixture();
  (embedMany as jest.Mock).mockResolvedValueOnce({ embeddings: Array.from({ length: 10 }, vector) })
    .mockResolvedValueOnce({ embeddings: [Array(1536).fill(Infinity)] });
  await expect(service.indexDocument('fixture', 'x'.repeat(8001))).resolves.toBe('doc');
  expect(prisma.$executeRawUnsafe).toHaveBeenCalledTimes(11);
  for (const call of prisma.$executeRawUnsafe.mock.calls) expect(call[5]).toBeNull();
});

it('writes valid embeddings and marks indexing complete', async () => {
  const { service, prisma } = fixture();
  (embedMany as jest.Mock).mockResolvedValueOnce({ embeddings: [vector()] });
  await expect(service.indexDocument('fixture', 'content')).resolves.toBe('doc');
  expect(prisma.$executeRawUnsafe).toHaveBeenCalledWith(expect.any(String), expect.any(String), 'doc', 'content', 0, JSON.stringify(vector()));
  expect(embedMany).toHaveBeenCalledWith(expect.objectContaining({ providerOptions: { openai: { dimensions: 1536 } }, abortSignal: expect.any(AbortSignal), maxRetries: 0 }));
  expect(prisma.document.update).toHaveBeenCalledWith({ where: { id: 'doc' }, data: { status: 'indexed' } });
});

it('falls back to text SQL, never invalid vector SQL, when the query dimension is wrong', async () => {
  const { service, prisma } = fixture();
  (embed as jest.Mock).mockResolvedValueOnce({ embedding: [0.1] });
  await expect(service.searchSimilarity('test', 5, 'owner')).resolves.toEqual([]);
  expect(prisma.$queryRawUnsafe).toHaveBeenCalledWith(expect.stringContaining('websearch_to_tsquery'), 'test', 5, 'owner');
  expect(prisma.$queryRawUnsafe.mock.calls[0][0]).not.toContain('<=>');
});

it('passes a valid query vector to the existing parameterized hybrid search', async () => {
  const { service, prisma } = fixture();
  (embed as jest.Mock).mockResolvedValueOnce({ embedding: vector() });
  await expect(service.searchSimilarity('test', 5, 'owner')).resolves.toEqual([]);
  expect(prisma.$queryRawUnsafe).toHaveBeenCalledWith(expect.stringContaining('vector_search'), JSON.stringify(vector()), 'test', 5, 'owner');
  expect(embed).toHaveBeenCalledWith(expect.objectContaining({ providerOptions: { openai: { dimensions: 1536 } }, abortSignal: expect.any(AbortSignal), maxRetries: 0 }));
});

it('does not invoke any cloud model when embedding configuration is absent or incompatible', async () => {
  for (const model of ['', 'text-embedding-v3']) {
    const { service, prisma } = fixture(model);
    await expect(service.searchSimilarity('test', 5, 'owner')).resolves.toEqual([]);
    await expect(service.indexDocument('fixture', 'test')).resolves.toBe('doc');
    expect(prisma.$queryRawUnsafe).toHaveBeenCalledWith(expect.stringContaining('websearch_to_tsquery'), 'test', 5, 'owner');
    expect(prisma.$executeRawUnsafe.mock.calls[0][5]).toBeNull();
  }
  expect(embed).not.toHaveBeenCalled();
  expect(embedMany).not.toHaveBeenCalled();
  expect(generateText).not.toHaveBeenCalled();
});

it('does not send a chat-provider key to a custom embedding endpoint', async () => {
  const { service, prisma } = fixture('fixture-model', {
    RAG_EMBEDDING_API_BASE: 'https://embedding.invalid/v1',
    RAG_EMBEDDING_API_KEY: '',
    DASHSCOPE_API_KEY: 'unrelated-chat-key',
  });
  await expect(service.searchSimilarity('test', 5, 'owner')).resolves.toEqual([]);
  expect(embed).not.toHaveBeenCalled();
  expect(prisma.$queryRawUnsafe).toHaveBeenCalledWith(expect.stringContaining('websearch_to_tsquery'), 'test', 5, 'owner');
});

it('fails closed for missing owner, system owner, and empty search before provider or SQL', async () => {
  const { service, prisma } = fixture();
  for (const [query, owner] of [['test', undefined], ['test', 'system'], [' ', 'owner']] as const) {
    await expect(service.searchSimilarity(query, 5, owner)).resolves.toEqual([]);
  }
  expect(embed).not.toHaveBeenCalled();
  expect(prisma.$queryRawUnsafe).not.toHaveBeenCalled();
});
