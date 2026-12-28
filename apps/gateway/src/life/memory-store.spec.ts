import {
  MemoryRejectedError,
  forgetMemory,
  memoryGloballyEnabled,
  memoryInjectionBlock,
  memorySettings,
  resetMemories,
  saveMemory,
  setMemoryGloballyEnabled,
  setMemorySettings,
  updateMemory,
} from './memory-store';

/** In-memory Prisma double covering exactly the store's queries. */
function fakePrisma() {
  const memories: any[] = [];
  const preferences = new Map<string, any>();
  let seq = 0;
  const prisma: any = {
    space: {
      findUnique: jest.fn(async ({ where }: any) => ({ id: where.id, type: 'life' })),
    },
    membership: {
      findUnique: jest.fn(async () => ({ id: 'membership-1', status: 'active' })),
      create: jest.fn(async () => ({})),
    },
    userPreference: {
      findUnique: jest.fn(async ({ where }: any) => preferences.get(where.userId) ?? null),
      upsert: jest.fn(async ({ where, create, update }: any) => {
        const next = { ...(preferences.get(where.userId) ?? create), ...update };
        preferences.set(where.userId, next);
        return next;
      }),
    },
    lifeMemory: {
      findMany: jest.fn(async ({ where, take }: any) => {
        let rows = memories.filter(
          (row) =>
            row.spaceId === where.spaceId &&
            (!where.content?.contains ||
              row.content.toLowerCase().includes(where.content.contains.toLowerCase())),
        );
        rows = [...rows].reverse();
        return take ? rows.slice(0, take) : rows;
      }),
      findFirst: jest.fn(async ({ where }: any) =>
        memories.find(
          (row) =>
            row.spaceId === where.spaceId &&
            (where.id === undefined || row.id === where.id) &&
            (where.content === undefined || row.content === where.content),
        ) ?? null,
      ),
      create: jest.fn(async ({ data }: any) => {
        const row = { id: `m${++seq}`, createdAt: new Date(), updatedAt: new Date(), ...data };
        memories.push(row);
        return row;
      }),
      count: jest.fn(async ({ where }: any) =>
        memories.filter((row) => row.spaceId === where.spaceId).length,
      ),
      update: jest.fn(async ({ where, data }: any) => {
        const row = memories.find((entry) => entry.id === where.id);
        Object.assign(row, data);
        return row;
      }),
      delete: jest.fn(async ({ where }: any) => {
        const index = memories.findIndex((row) => row.id === where.id);
        return memories.splice(index, 1)[0];
      }),
      deleteMany: jest.fn(async ({ where }: any) => {
        const before = memories.length;
        for (let i = memories.length - 1; i >= 0; i--) {
          if (
            memories[i].spaceId === where.spaceId &&
            (!where.id?.in || where.id.in.includes(memories[i].id))
          ) {
            memories.splice(i, 1);
          }
        }
        return { count: before - memories.length };
      }),
    },
  };
  return { prisma, memories };
}

describe('memory-store (A5)', () => {
  it('saves into the user Life Space and deduplicates exact content', async () => {
    const { prisma, memories } = fakePrisma();
    const first = await saveMemory(prisma, 'u1', { content: '偏好中文回答', type: 'preference' });
    expect(first.deduplicated).toBe(false);
    expect(first.memory.spaceId).toBe('life-u1');
    const again = await saveMemory(prisma, 'u1', { content: '偏好中文回答' });
    expect(again.deduplicated).toBe(true);
    expect(memories).toHaveLength(1);
  });

  it('refuses sensitive content and oversized content', async () => {
    const { prisma } = fakePrisma();
    await expect(saveMemory(prisma, 'u1', { content: 'password: hunter2' }))
      .rejects.toBeInstanceOf(MemoryRejectedError);
    await expect(saveMemory(prisma, 'u1', { content: 'x'.repeat(2001) }))
      .rejects.toBeInstanceOf(MemoryRejectedError);
    await expect(saveMemory(prisma, 'u1', { content: '  ' }))
      .rejects.toBeInstanceOf(MemoryRejectedError);
    // Tags pass the same sensitive guard as content.
    await expect(saveMemory(prisma, 'u1', {
      content: '普通事实', tags: ['bearer abcdefghijklmnop1234'],
    })).rejects.toBeInstanceOf(MemoryRejectedError);
  });

  it('sensitive-topic switch: marked save refused by default, stored when on', async () => {
    const { prisma, memories } = fakePrisma();
    // Defaults: global on, sensitive topics off.
    await expect(memorySettings(prisma, 'u1')).resolves.toEqual({
      memoryEnabled: true,
      memorySensitiveTopicsEnabled: false,
    });
    // Ordinary topic facts save unmarked (no topic wordlist).
    for (const content of [
      '用户是家族企业创始人',
      '用户支持党建模块的开发',
      'I have a meeting tomorrow',
    ]) {
      await expect(saveMemory(prisma, 'u1', { content })).resolves.toMatchObject({
        deduplicated: false,
      });
    }
    // Model-marked sensitive save is refused while the switch is off.
    await expect(saveMemory(prisma, 'u1', {
      content: '用户患有糖尿病', sensitiveTopic: true,
    })).rejects.toThrow(/sensitive-topic memory is off/);
    expect(memories.some((row) => row.content.includes('糖尿病'))).toBe(false);
    // Guidance states the off state to the model.
    expect(await memoryInjectionBlock(prisma, 'u1')).toContain('OFF');
    // Switch on: marked save stores, guidance states the on state.
    await expect(setMemorySettings(prisma, 'u1', {
      memorySensitiveTopicsEnabled: true,
    })).resolves.toEqual({
      memoryEnabled: true,
      memorySensitiveTopicsEnabled: true,
    });
    await expect(saveMemory(prisma, 'u1', {
      content: '用户患有糖尿病', sensitiveTopic: true,
    })).resolves.toMatchObject({ deduplicated: false });
    expect(await memoryInjectionBlock(prisma, 'u1')).toContain('ON');
    // Hard floor still refuses with the switch on, tags included.
    await expect(saveMemory(prisma, 'u1', {
      content: '身份证 110101199001011234', sensitiveTopic: true,
    })).rejects.toThrow(/never saved to memory/);
    await expect(saveMemory(prisma, 'u1', {
      content: '普通事实', tags: ['password: hunter2'], sensitiveTopic: true,
    })).rejects.toBeInstanceOf(MemoryRejectedError);
  });

  it('forget by query deletes matching memories only in own space', async () => {
    const { prisma } = fakePrisma();
    await saveMemory(prisma, 'u1', { content: '住在南京' });
    await saveMemory(prisma, 'u1', { content: '喜欢南京的秋天' });
    await saveMemory(prisma, 'u2', { content: '住在南京' });
    const result = await forgetMemory(prisma, 'u1', { query: '南京' });
    expect(result.deleted).toBe(2);
    const block = await memoryInjectionBlock(prisma, 'u2');
    expect(block).toContain('住在南京');
  });

  it('update edits own memory and hides other users\u2019', async () => {
    const { prisma } = fakePrisma();
    const { memory } = await saveMemory(prisma, 'u1', { content: '旧事实' });
    const updated = await updateMemory(prisma, 'u1', memory.id, { content: '新事实' });
    expect(updated?.content).toBe('新事实');
    expect(await updateMemory(prisma, 'u2', memory.id, { content: '篡改' })).toBeUndefined();
  });

  it('global switch defaults on, pause keeps stored memories, reset deletes', async () => {
    const { prisma } = fakePrisma();
    expect(await memoryGloballyEnabled(prisma, 'u1')).toBe(true);
    await saveMemory(prisma, 'u1', { content: '一条记忆' });
    await setMemoryGloballyEnabled(prisma, 'u1', false);
    expect(await memoryGloballyEnabled(prisma, 'u1')).toBe(false);
    expect(await memoryInjectionBlock(prisma, 'u1')).toBeUndefined();
    await setMemoryGloballyEnabled(prisma, 'u1', true);
    expect(await memoryInjectionBlock(prisma, 'u1')).toContain('一条记忆');
    expect(await resetMemories(prisma, 'u1')).toEqual({ deleted: 1 });
    expect(await memoryInjectionBlock(prisma, 'u1')).toContain('No memories saved yet');
  });

  it('without the write tool, injection is read-only and never points at the tool (issue 5)', async () => {
    const { prisma } = fakePrisma();
    // No memories + no write tool: nothing injected at all.
    expect(await memoryInjectionBlock(prisma, 'u1', { read: false, write: false })).toBeUndefined();
    await saveMemory(prisma, 'u1', { content: '偏好中文回答' });
    const block = await memoryInjectionBlock(prisma, 'u1', { read: false, write: false });
    expect(block).toContain('偏好中文回答');
    expect(block).not.toContain('memory tool');
    // Read-only tool access: list guidance only, no save guidance.
    const readOnly = await memoryInjectionBlock(prisma, 'u1', { read: true, write: false });
    expect(readOnly).not.toContain('save it with the memory tool');
  });

  it('injection block carries guidance and caps recalled chars', async () => {
    const { prisma } = fakePrisma();
    for (let i = 0; i < 10; i++) {
      await saveMemory(prisma, 'u1', { content: `事实${i} ${'长'.repeat(900)}` });
    }
    const block = await memoryInjectionBlock(prisma, 'u1');
    expect(block).toContain('[Ocean memory]');
    expect(block).toContain('memory tool');
    expect(block).toContain('older memories omitted');
    expect(block!.length).toBeLessThan(8_000);
    const noTool = await memoryInjectionBlock(prisma, 'u1', { read: false, write: false });
    expect(noTool).toContain('older memories omitted.)');
    expect(noTool).not.toContain('memory tool');
  });
});
