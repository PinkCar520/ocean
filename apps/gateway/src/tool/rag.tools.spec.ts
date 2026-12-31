import { createRagSearchTool } from './rag.tools';

describe('rag_search tool (18A)', () => {
  it('resolves run owner dbId to workId and returns titled results', async () => {
    const searchSimilarity = jest.fn().mockResolvedValue([
      { title: 'Doc', content: 'body', rrf_score: 0.5 },
    ]);
    const tool = createRagSearchTool(
      { searchSimilarity } as never,
      { user: { findUnique: jest.fn().mockResolvedValue({ workId: 'W1' }) } } as never,
    );
    const out = await tool.execute(
      { query: 'limit', limit: 3 },
      { runId: 'r1', userId: 'db-1' },
    );
    expect(searchSimilarity).toHaveBeenCalledWith('limit', 3, 'W1', { memoryDomain: 'chat' });
    expect(out).toEqual({
      status: 'Success',
      results: [{ title: 'Doc', content: 'body', score: 0.5 }],
    });
  });

  it('refuses without run context or unknown owner', async () => {
    const tool = createRagSearchTool(
      { searchSimilarity: jest.fn() } as never,
      { user: { findUnique: jest.fn().mockResolvedValue(null) } } as never,
    );
    await expect(tool.execute({ query: 'x' })).rejects.toThrow(/run context/);
    await expect(
      tool.execute({ query: 'x' }, { runId: 'r', userId: 'db-x' }),
    ).rejects.toThrow(/unknown run owner/);
  });
});
