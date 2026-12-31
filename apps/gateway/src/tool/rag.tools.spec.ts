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
      { runId: 'r1', userId: 'db-1', memoryDomain: 'work', memoryEnabled: true },
    );
    expect(searchSimilarity).toHaveBeenCalledWith('limit', 3, 'W1', {
      memoryDomain: 'work',
      memoryEnabled: true,
    });
    expect(out).toEqual({
      status: 'Success',
      results: [{ title: 'Doc', content: 'body', score: 0.5 }],
    });
  });

  it('passes no domain stamp through instead of defaulting one', async () => {
    const searchSimilarity = jest.fn().mockResolvedValue([]);
    const tool = createRagSearchTool(
      { searchSimilarity } as never,
      { user: { findUnique: jest.fn().mockResolvedValue({ workId: 'W1' }) } } as never,
    );
    await tool.execute({ query: 'x' }, { runId: 'r', userId: 'db-1', memoryEnabled: false });
    expect(searchSimilarity).toHaveBeenCalledWith('x', 5, 'W1', {
      memoryDomain: undefined,
      memoryEnabled: false,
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
