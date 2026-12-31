jest.mock('ai', () => ({ embed: jest.fn(), embedMany: jest.fn(), generateText: jest.fn() }));
jest.mock('@ai-sdk/openai', () => ({ createOpenAI: jest.fn(() => ({ embedding: jest.fn(), chat: jest.fn() })) }));
import { RAGController } from './rag.controller';

describe('RAGController search memory stamp (docs/specs/memory.md)', () => {
  function fixture() {
    const searchSimilarity = jest.fn(async () => []);
    const controller = new RAGController(
      { searchSimilarity } as never,
      { authenticate: jest.fn(async () => null) } as never,
    );
    return { controller, searchSimilarity };
  }
  const req = { user: { workId: 'user-1' } };

  it('absent memoryEnabled stamp means documents only', async () => {
    const { controller, searchSimilarity } = fixture();
    await controller.search(req, { query: 'q', memoryDomain: 'work' });
    expect(searchSimilarity).toHaveBeenCalledWith('q', 5, 'user-1', {
      memoryDomain: 'work',
      memoryEnabled: false,
    });
  });

  it('explicit true stamp reads memory; explicit false does not', async () => {
    const { controller, searchSimilarity } = fixture();
    await controller.search(req, {
      query: 'q', memoryDomain: 'chat', memoryEnabled: true,
    });
    expect(searchSimilarity).toHaveBeenLastCalledWith('q', 5, 'user-1', {
      memoryDomain: 'chat',
      memoryEnabled: true,
    });
    await controller.search(req, {
      query: 'q', memoryDomain: 'chat', memoryEnabled: false,
    });
    expect(searchSimilarity).toHaveBeenLastCalledWith('q', 5, 'user-1', {
      memoryDomain: 'chat',
      memoryEnabled: false,
    });
  });
});
