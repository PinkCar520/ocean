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

it('validates the complete indexing batch before any chunk write', async () => {
  const { service, prisma } = fixture();
  (embedMany as jest.Mock).mockResolvedValueOnce({ embeddings: [vector()] });
  await expect(service.indexDocument('fixture', 'x'.repeat(801))).rejects.toThrow('cardinality mismatch');
  expect(prisma.$executeRawUnsafe).not.toHaveBeenCalled();
  expect(prisma.document.update).not.toHaveBeenCalled();
});

it('rejects invalid components in a later batch before writing earlier valid vectors', async () => {
  const { service, prisma } = fixture();
  (embedMany as jest.Mock).mockResolvedValueOnce({ embeddings: Array.from({ length: 10 }, vector) })
    .mockResolvedValueOnce({ embeddings: [Array(1536).fill(Infinity)] });
  await expect(service.indexDocument('fixture', 'x'.repeat(8001))).rejects.toThrow('invalid numeric component');
  expect(prisma.$executeRawUnsafe).not.toHaveBeenCalled();
});

it('writes valid embeddings and marks indexing complete', async () => {
  const { service, prisma } = fixture();
  (embedMany as jest.Mock).mockResolvedValueOnce({ embeddings: [vector()] });
  await expect(service.indexDocument('fixture', 'content')).resolves.toBe('doc');
  expect(prisma.$executeRawUnsafe).toHaveBeenCalledTimes(1);
  expect(embedMany).toHaveBeenCalledWith(expect.objectContaining({ providerOptions: { openai: { dimensions: 1536 } }, abortSignal: expect.any(AbortSignal), maxRetries: 0 }));
  expect(prisma.document.update).toHaveBeenCalledWith({ where: { id: 'doc' }, data: { status: 'indexed' } });
});

it('rejects a query vector with incompatible dimensions before issuing SQL', async () => {
  const { service, prisma } = fixture();
  (embed as jest.Mock).mockResolvedValueOnce({ embedding: [0.1] });
  await expect(service.searchSimilarity('test')).rejects.toThrow('dimension mismatch');
  expect(prisma.$queryRawUnsafe).not.toHaveBeenCalled();
});

it('passes a valid query vector to the existing parameterized search', async () => {
  const { service, prisma } = fixture();
  (embed as jest.Mock).mockResolvedValueOnce({ embedding: vector() });
  await expect(service.searchSimilarity('test')).resolves.toEqual([]);
  expect(prisma.$queryRawUnsafe).toHaveBeenCalledWith(expect.any(String), JSON.stringify(vector()), 'test', 5);
  expect(embed).toHaveBeenCalledWith(expect.objectContaining({ providerOptions: { openai: { dimensions: 1536 } }, abortSignal: expect.any(AbortSignal), maxRetries: 0 }));
});

it('fails before any embedding request or vector SQL for missing or incompatible model', async () => {
  (embed as jest.Mock).mockClear();
  (embedMany as jest.Mock).mockClear();
  for (const model of ['', 'text-embedding-v3']) {
    const { service, prisma } = fixture(model);
    await expect(service.searchSimilarity('test')).rejects.toThrow(/explicitly identify|does not support/);
    await expect(service.indexDocument('fixture', 'test')).rejects.toThrow(/explicitly identify|does not support/);
    expect(prisma.$queryRawUnsafe).not.toHaveBeenCalled();
    expect(prisma.$executeRawUnsafe).not.toHaveBeenCalled();
  }
  expect(embed).not.toHaveBeenCalled();
  expect(embedMany).not.toHaveBeenCalled();
});

it('does not send a chat-provider key to a custom embedding endpoint', async () => {
  (embed as jest.Mock).mockClear();
  const { service, prisma } = fixture('fixture-model', {
    RAG_EMBEDDING_API_BASE: 'https://embedding.invalid/v1',
    RAG_EMBEDDING_API_KEY: '',
    DASHSCOPE_API_KEY: 'unrelated-chat-key',
  });
  await expect(service.searchSimilarity('test')).rejects.toThrow('credentials are missing');
  expect(embed).not.toHaveBeenCalled();
  expect(prisma.$queryRawUnsafe).not.toHaveBeenCalled();
});
