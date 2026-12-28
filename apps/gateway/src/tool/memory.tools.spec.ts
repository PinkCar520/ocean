import { createMemoryTool } from './memory.tools';

/** Minimal Prisma double: one stored memory, switchable global flag. */
function fakePrisma(enabled: boolean) {
  const memories = [{
    id: 'm1', content: '住在南京', type: 'note', tags: [], spaceId: 'life-u1',
  }];
  const prisma: any = {
    userPreference: {
      findUnique: jest.fn(async () => ({ memoryEnabled: enabled })),
    },
    lifeMemory: {
      findMany: jest.fn(async ({ where }: any) => memories.filter(
        (row) => row.spaceId === where.spaceId
          && (!where.content?.contains
            || row.content.includes(where.content.contains)),
      )),
      findFirst: jest.fn(async ({ where }: any) => memories.find(
        (row) => row.spaceId === where.spaceId && row.id === where.id,
      ) ?? null),
      delete: jest.fn(async ({ where }: any) => {
        const index = memories.findIndex((row) => row.id === where.id);
        return memories.splice(index, 1)[0];
      }),
      deleteMany: jest.fn(async ({ where }: any) => {
        const before = memories.length;
        for (let i = memories.length - 1; i >= 0; i--) {
          if (memories[i].spaceId === where.spaceId
            && where.id.in.includes(memories[i].id)) memories.splice(i, 1);
        }
        return { count: before - memories.length };
      }),
    },
  };
  return { prisma, memories };
}

describe('memory tool global switch (pause semantics)', () => {
  it('list is gated while memory is off', async () => {
    const { prisma } = fakePrisma(false);
    const tool = createMemoryTool(prisma);
    const result: any = await tool.execute({ action: 'list' }, { userId: 'u1' } as any);
    expect(result.memories).toEqual([]);
    expect(result.error).toContain('turned off');
    expect(prisma.lifeMemory.findMany).not.toHaveBeenCalled();
  });

  it('save is refused while memory is off', async () => {
    const { prisma } = fakePrisma(false);
    const tool = createMemoryTool(prisma);
    const result: any = await tool.execute(
      { action: 'save', content: '新事实' }, { userId: 'u1' } as any);
    expect(result.saved).toBe(false);
    expect(result.error).toContain('nothing was stored');
  });

  it('forget still deletes while memory is off', async () => {
    const { prisma, memories } = fakePrisma(false);
    const tool = createMemoryTool(prisma);
    const result: any = await tool.execute(
      { action: 'forget', query: '南京' }, { userId: 'u1' } as any);
    expect(result.forgotten).toBe(1);
    expect(memories).toHaveLength(0);
  });

  it('list returns memories while memory is on', async () => {
    const { prisma } = fakePrisma(true);
    const tool = createMemoryTool(prisma);
    const result: any = await tool.execute({ action: 'list' }, { userId: 'u1' } as any);
    expect(result.memories).toHaveLength(1);
    expect(result.memories[0].content).toBe('住在南京');
  });
});
