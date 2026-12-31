jest.mock('ai', () => ({ embed: jest.fn(), embedMany: jest.fn(), generateText: jest.fn() }));
jest.mock('@ai-sdk/openai', () => ({ createOpenAI: jest.fn(() => ({ embedding: jest.fn(), chat: jest.fn() })) }));
import { embed, embedMany, generateText } from 'ai';
import { RAGService } from './rag.service';
import { createOpenAI } from '@ai-sdk/openai';
import {
  clearProviderConfigOverrides,
  setProviderConfigOverrides,
} from '../ai/provider-config.cache';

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

it('merges active in-domain memories into retrieval with citations, pending/cross-domain excluded', async () => {
  const { service, prisma } = fixture('');
  const memories = [
    {
      id: 'mem-life', content: '用户住在南京', type: 'note', tags: [],
      source: 'olo', visibility: 'life', status: 'active',
      spaceId: 'life-db-1', updatedAt: new Date(),
    },
    {
      id: 'mem-work', content: '南京项目使用 pnpm', type: 'note', tags: [],
      source: 'code', visibility: 'work', status: 'active',
      spaceId: 'life-db-1', updatedAt: new Date(),
    },
    {
      id: 'mem-pending', content: '南京待确认事实', type: 'note', tags: [],
      source: 'olo', visibility: 'life', status: 'pending',
      spaceId: 'life-db-1', updatedAt: new Date(),
    },
  ];
  (prisma as any).user = {
    findUnique: jest.fn().mockResolvedValue({ id: 'db-1' }),
  };
  (prisma as any).userPreference = {
    findUnique: jest.fn().mockResolvedValue({
      memoryEnabled: true,
      memorySensitiveTopicsEnabled: false,
    }),
  };
  (prisma as any).lifeMemory = {
    findMany: jest.fn(async ({ where }: any) => memories.filter((row) =>
      row.spaceId === where.spaceId
      && row.status === where.status
      && where.visibility.in.includes(row.visibility))),
  };
  // No stamped domain: documents only, memory never defaults in.
  const unstamped = await service.searchSimilarity('南京', 5, 'owner');
  expect(unstamped).toEqual([]);
  // Memory off for the turn (session/incognito/side chat): no branch.
  const offHits = await service.searchSimilarity('南京', 5, 'owner', {
    memoryDomain: 'chat',
    memoryEnabled: false,
  });
  expect(offHits).toEqual([]);
  // Work-domain retrieval: only the work memory merges.
  const workHits = await service.searchSimilarity('南京', 5, 'owner', { memoryDomain: 'work' });
  expect(workHits.map((hit: any) => hit.memoryId)).toEqual(['mem-work']);
  expect(workHits[0]).toMatchObject({ source: 'memory' });
  expect(workHits[0].citation).toContain('[memory:mem-work');
  // Main-dialogue retrieval sees both domains, never pending.
  const chatHits = await service.searchSimilarity('南京', 5, 'owner', { memoryDomain: 'chat' });
  expect(chatHits.map((hit: any) => hit.memoryId).sort()).toEqual(['mem-life', 'mem-work']);
  // Global pause closes the branch even with a stamped domain.
  (prisma as any).userPreference.findUnique.mockResolvedValue({
    memoryEnabled: false,
    memorySensitiveTopicsEnabled: false,
  });
  const pausedHits = await service.searchSimilarity('南京', 5, 'owner', { memoryDomain: 'chat' });
  expect(pausedHits).toEqual([]);
});

it('syncs memory embeddings by content hash and skips fresh rows', async () => {
  const { service, prisma } = fixture();
  const { createHash } = await import('node:crypto');
  const freshHash = createHash('sha256').update('新鲜记忆').digest('hex');
  (prisma as any).lifeMemory = { findMany: jest.fn() };
  prisma.$queryRawUnsafe.mockResolvedValue([
    { id: 'stale', content: '过期记忆', contentHash: 'old', has_embedding: true },
    { id: 'fresh', content: '新鲜记忆', contentHash: freshHash, has_embedding: true },
    { id: 'missing', content: '未索引记忆', contentHash: null, has_embedding: false },
  ]);
  (embedMany as jest.Mock).mockResolvedValueOnce({
    embeddings: [vector(), vector()],
  });
  await expect(service.syncMemoryIndex('db-1')).resolves.toBe(2);
  expect(embedMany).toHaveBeenCalledWith(
    expect.objectContaining({ values: ['过期记忆', '未索引记忆'] }),
  );
  const updates = prisma.$executeRawUnsafe.mock.calls
    .filter((call: any[]) => String(call[0]).includes('UPDATE life_memories'));
  expect(updates).toHaveLength(2);
  expect(updates.map((call: any[]) => call[3]).sort()).toEqual(['missing', 'stale']);
});

it('consumes interface-managed DashScope configuration for embeddings', async () => {
  setProviderConfigOverrides({
    dashscope: {
      apiKey: 'settings-key',
      baseURL: 'https://proxy.example.com/v1',
    },
  });
  try {
    const { service } = fixture('fixture-model', {
      RAG_EMBEDDING_API_KEY: '',
    });
    (embed as jest.Mock).mockResolvedValueOnce({ embedding: vector() });
    await expect(service.searchSimilarity('test', 5, 'owner')).resolves.toEqual([]);
    expect(createOpenAI).toHaveBeenCalledWith(
      expect.objectContaining({
        baseURL: 'https://proxy.example.com/v1',
        apiKey: 'settings-key',
      }),
    );
  } finally {
    clearProviderConfigOverrides();
  }
});
