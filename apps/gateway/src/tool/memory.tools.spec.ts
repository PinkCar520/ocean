import { createMemoryTool } from './memory.tools';

/** Minimal Prisma double: one stored memory, switchable global flag. */
function fakePrisma(enabled: boolean, sensitiveTopics = false) {
  const memories: any[] = [{
    id: 'm1', content: '住在南京', type: 'note', tags: [], spaceId: 'life-u1',
    source: 'chat', visibility: 'life', status: 'active',
  }];
  let seq = 1;
  const prisma: any = {
    userPreference: {
      findUnique: jest.fn(async () => ({
        memoryEnabled: enabled,
        memorySensitiveTopicsEnabled: sensitiveTopics,
      })),
    },
    space: {
      findUnique: jest.fn(async ({ where }: any) => ({ id: where.id, type: 'life' })),
    },
    membership: {
      findUnique: jest.fn(async () => ({ id: 'membership-1', status: 'active' })),
      create: jest.fn(async () => ({})),
    },
    lifeMemory: {
      findMany: jest.fn(async ({ where }: any) => memories.filter(
        (row) => row.spaceId === where.spaceId
          && (where.status === undefined || (row.status ?? 'active') === where.status)
          && (where.visibility?.in === undefined
            || where.visibility.in.includes(row.visibility ?? 'life'))
          && (!where.content?.contains
            || row.content.includes(where.content.contains)),
      )),
      findFirst: jest.fn(async ({ where }: any) => memories.find(
        (row) => row.spaceId === where.spaceId
          && (where.id === undefined || row.id === where.id)
          && (where.content === undefined || row.content === where.content)
          && (where.visibility === undefined
            || (typeof where.visibility === 'string'
              ? (row.visibility ?? 'life') === where.visibility
              : where.visibility.in.includes(row.visibility ?? 'life'))),
      ) ?? null),
      create: jest.fn(async ({ data }: any) => {
        const row = { id: `m${++seq}`, ...data };
        memories.push(row);
        return row;
      }),
      count: jest.fn(async ({ where }: any) => memories.filter(
        (row) => row.spaceId === where.spaceId,
      ).length),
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

  it('marked sensitive save is refused while the switch is off', async () => {
    const { prisma, memories } = fakePrisma(true, false);
    const tool = createMemoryTool(prisma);
    const result: any = await tool.execute(
      { action: 'save', content: '用户患有糖尿病', sensitiveTopic: true },
      { userId: 'u1' } as any);
    expect(result.saved).toBe(false);
    expect(result.decision).toBe('ask');
    expect(result.error).toContain('sensitive-topic memory is off');
    // Pending candidate: kept for owner confirmation, not active.
    expect(memories).toHaveLength(2);
    expect(memories[1].status).toBe('pending');
    expect(result.pendingId).toBe(memories[1].id);
    // Unmarked ordinary topic facts still save.
    const ordinary: any = await tool.execute(
      { action: 'save', content: '用户支持党建模块的开发' },
      { userId: 'u1' } as any);
    expect(ordinary.saved).toBe(true);
  });

  it('marked sensitive save stores with notice while on; hard block refuses', async () => {
    const { prisma } = fakePrisma(true, true);
    const tool = createMemoryTool(prisma);
    const saved: any = await tool.execute(
      { action: 'save', content: '用户患有糖尿病', sensitiveTopic: true },
      { userId: 'u1' } as any);
    expect(saved).toMatchObject({ saved: true, sensitiveTopic: true });
    expect(saved.notice).toContain('sensitive-topic memory');
    const refused: any = await tool.execute(
      { action: 'save', content: '身份证 110101199001011234', sensitiveTopic: true },
      { userId: 'u1' } as any);
    expect(refused.saved).toBe(false);
    expect(refused.error).toContain('never saved to memory');
  });

  it('list returns memories while memory is on', async () => {
    const { prisma } = fakePrisma(true);
    const tool = createMemoryTool(prisma);
    const result: any = await tool.execute({ action: 'list' }, { userId: 'u1' } as any);
    expect(result.memories).toHaveLength(1);
    expect(result.memories[0].content).toBe('住在南京');
  });
});

describe('memory tool unified domains (docs/specs/memory.md)', () => {
  it('device turn writes life-domain source=olo and cannot see work memories', async () => {
    const { prisma, memories } = fakePrisma(true);
    memories.push({
      id: 'm9', content: '项目事实', type: 'note', tags: [], spaceId: 'life-u1',
      source: 'code', visibility: 'work', status: 'active',
    });
    const tool = createMemoryTool(prisma);
    const saved: any = await tool.execute(
      { action: 'save', content: '早上七点起床' },
      { userId: 'u1', memoryDomain: 'olo' } as any);
    expect(saved).toMatchObject({ saved: true, source: 'olo', visibility: 'life' });
    const listed: any = await tool.execute(
      { action: 'list' }, { userId: 'u1', memoryDomain: 'olo' } as any);
    expect(listed.memories.map((m: any) => m.content)).not.toContain('项目事实');
    expect(listed.memories.map((m: any) => m.content)).toContain('早上七点起床');
    // Main dialogue sees both domains.
    const chatListed: any = await tool.execute(
      { action: 'list' }, { userId: 'u1', memoryDomain: 'chat' } as any);
    expect(chatListed.memories.map((m: any) => m.content)).toContain('项目事实');
    // Search returns citations and respects the domain.
    const hits: any = await tool.execute(
      { action: 'search', query: '项目' }, { userId: 'u1', memoryDomain: 'olo' } as any);
    expect(hits.memories).toEqual([]);
  });

  it('model-claimed explicitUserRequest is not trusted; owner words are', async () => {
    const { prisma, memories } = fakePrisma(true, false);
    const tool = createMemoryTool(prisma);
    // Claim without a remember request in the owner's words:
    // sensitive candidate pends instead of storing.
    const claimed: any = await tool.execute(
      {
        action: 'save', content: '用户患有糖尿病',
        sensitiveTopic: true, explicitUserRequest: true,
      },
      { userId: 'u1', userRequest: '我最近身体不太好' } as any);
    expect(claimed.saved).toBe(false);
    expect(claimed.decision).toBe('ask');
    expect(memories.at(-1).status).toBe('pending');
    // A no-memory turn stamp closes list/search/save/forget.
    const off: any = await tool.execute(
      { action: 'search', query: '南京' },
      { userId: 'u1', memoryEnabled: false } as any);
    expect(off.memories).toEqual([]);
    const offForget: any = await tool.execute(
      { action: 'forget', query: '南京' },
      { userId: 'u1', memoryEnabled: false } as any);
    expect(offForget.forgotten).toBe(0);
  });
});
