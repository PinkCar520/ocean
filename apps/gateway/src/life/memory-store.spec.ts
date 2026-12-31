import {
  MemoryRejectedError,
  adjudicateAndSaveMemory,
  approveMemory,
  forgetMemory,
  listMemories,
  searchMemories,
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
  const audits: any[] = [];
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
    auditLog: {
      create: jest.fn(async ({ data }: any) => {
        audits.push(data);
        return { id: `a${audits.length}` };
      }),
    },
    lifeMemory: {
      findMany: jest.fn(async ({ where, take }: any) => {
        let rows = memories.filter(
          (row) =>
            row.spaceId === where.spaceId &&
            (where.status === undefined || (row.status ?? 'active') === where.status) &&
            (where.visibility?.in === undefined ||
              where.visibility.in.includes(row.visibility ?? 'life')) &&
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
            (where.content === undefined || row.content === where.content) &&
            (where.visibility === undefined ||
              (typeof where.visibility === 'string'
                ? (row.visibility ?? 'life') === where.visibility
                : where.visibility.in.includes(row.visibility ?? 'life'))) &&
            (where.sourceRef === undefined || row.sourceRef === where.sourceRef),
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
  return { prisma, memories, audits };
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
    // Model-marked sensitive save waits as a pending candidate
    // while the switch is off: not active, never recalled.
    await expect(saveMemory(prisma, 'u1', {
      content: '用户患有糖尿病', sensitiveTopic: true,
    })).rejects.toThrow(/sensitive-topic memory is off/);
    const pending = memories.find((row) => row.content.includes('糖尿病'));
    expect(pending.status).toBe('pending');
    expect(await memoryInjectionBlock(prisma, 'u1')).not.toContain('糖尿病');
    // Guidance states the off state to the model.
    expect(await memoryInjectionBlock(prisma, 'u1')).toContain('OFF');
    // Switch on: marked save stores, guidance states the on state.
    await expect(setMemorySettings(prisma, 'u1', {
      memorySensitiveTopicsEnabled: true,
    })).resolves.toEqual({
      memoryEnabled: true,
      memorySensitiveTopicsEnabled: true,
    });
    // Switch on: the same fact confirms the pending candidate
    // instead of duplicating it.
    await expect(saveMemory(prisma, 'u1', {
      content: '用户患有糖尿病', sensitiveTopic: true,
    })).resolves.toMatchObject({ deduplicated: true });
    expect(pending.status).toBe('active');
    expect(memories.filter((row) => row.content.includes('糖尿病'))).toHaveLength(1);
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
    const { prisma, audits } = fakePrisma();
    prisma.$executeRawUnsafe = jest.fn(async () => 1);
    const { memory } = await saveMemory(prisma, 'u1', { content: '旧事实' });
    const updated = await updateMemory(prisma, 'u1', memory.id, { content: '新事实' });
    expect(updated?.content).toBe('新事实');
    // Content edit nulls the stale vector so the index rebuilds,
    // and the edit is audited without the content.
    expect(prisma.$executeRawUnsafe).toHaveBeenCalledWith(
      expect.stringContaining('embedding = NULL'), memory.id, 'life-u1',
    );
    const updateAudit = audits.find((row: any) => row.action === 'memory.updated');
    expect(updateAudit).toBeTruthy();
    expect(JSON.stringify(updateAudit)).not.toContain('新事实');
    expect(await updateMemory(prisma, 'u2', memory.id, { content: '篡改' })).toBeUndefined();
  });

  it('content edit, vector nulling and audit share one transaction', async () => {
    const { prisma, memories, audits } = fakePrisma();
    const { memory } = await saveMemory(prisma, 'u1', { content: '旧事实' });
    const calls: string[] = [];
    prisma.$transaction = jest.fn(async (fn: any) => {
      calls.push('tx-begin');
      const tx = {
        ...prisma,
        lifeMemory: {
          ...prisma.lifeMemory,
          update: jest.fn(async (args: any) => {
            calls.push('update');
            return prisma.lifeMemory.update(args);
          }),
        },
        $executeRawUnsafe: jest.fn(async () => { calls.push('null-embedding'); return 1; }),
        auditLog: {
          create: jest.fn(async (args: any) => {
            calls.push('audit');
            return prisma.auditLog.create(args);
          }),
        },
      };
      const result = await fn(tx);
      calls.push('tx-commit');
      return result;
    });
    const updated = await updateMemory(prisma, 'u1', memory.id, { content: '新事实' });
    expect(updated?.content).toBe('新事实');
    expect(calls).toEqual(['tx-begin', 'update', 'null-embedding', 'audit', 'tx-commit']);
    expect(memories[0].content).toBe('新事实');
    expect(audits.some((row: any) => row.action === 'memory.updated')).toBe(true);
    // Vector nulling failure rolls the whole edit back: the error
    // propagates out of the transaction instead of leaving new
    // content behind a stale embedding.
    prisma.$transaction = jest.fn(async (fn: any) => fn({
      ...prisma,
      $executeRawUnsafe: jest.fn(async () => { throw new Error('raw failed'); }),
    }));
    await expect(updateMemory(prisma, 'u1', memory.id, { content: '再改' }))
      .rejects.toThrow('raw failed');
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
    expect(block).toContain('more memories omitted');
    expect(block!.length).toBeLessThan(8_000);
    const noTool = await memoryInjectionBlock(prisma, 'u1', { read: false, write: false });
    expect(noTool).toContain('more memories omitted.)');
    expect(noTool).not.toContain('memory tool');
  });
});

describe('unified memory (docs/specs/memory.md)', () => {
  it('device-perception write is visible in main dialogue; chat write visible to device turns', async () => {
    const { prisma } = fakePrisma();
    const fromDevice = await adjudicateAndSaveMemory(prisma, 'u1', {
      content: '用户通常早上七点起床',
      source: 'olo',
      domain: 'olo',
      confidence: 0.95,
      sourceRef: 'obs_1',
    });
    expect(fromDevice.adjudication.decision).toBe('store');
    expect(fromDevice.memory).toMatchObject({ source: 'olo', visibility: 'life', status: 'active' });
    // Main dialogue recall sees it, with a citation handle.
    const chatBlock = await memoryInjectionBlock(
      prisma, 'u1', { read: true, write: true }, { domain: 'chat', query: '起床时间' },
    );
    expect(chatBlock).toContain('早上七点起床');
    expect(chatBlock).toContain('source=olo');
    // Chat write (life default) is visible to device turns.
    await saveMemory(prisma, 'u1', { content: '用户偏好中文回答', source: 'chat', domain: 'chat' });
    const deviceList = await listMemories(prisma, 'u1', 'olo');
    expect(deviceList.map((row: any) => row.content)).toContain('用户偏好中文回答');
    const deviceBlock = await memoryInjectionBlock(
      prisma, 'u1', { read: true, write: true }, { domain: 'olo' },
    );
    expect(deviceBlock).toContain('偏好中文回答');
  });

  it('visibility domains isolate life and work in both directions', async () => {
    const { prisma } = fakePrisma();
    await saveMemory(prisma, 'u1', { content: '生活记录甲', source: 'olo', domain: 'olo' });
    await saveMemory(prisma, 'u1', { content: '项目事实乙', source: 'code', domain: 'work' });
    await saveMemory(prisma, 'u1', {
      content: '主对话写的工作事实丙', source: 'chat', domain: 'chat', visibility: 'work',
    });
    // A device turn cannot widen its domain by requesting work.
    const clamped = await adjudicateAndSaveMemory(prisma, 'u1', {
      content: '设备试图写工作域丁', source: 'olo', domain: 'olo', visibility: 'work',
    });
    expect(clamped.memory?.visibility).toBe('life');

    const deviceContents = (await listMemories(prisma, 'u1', 'olo')).map((r: any) => r.content);
    expect(deviceContents).toContain('生活记录甲');
    expect(deviceContents).not.toContain('项目事实乙');
    expect(deviceContents).not.toContain('主对话写的工作事实丙');
    const workContents = (await listMemories(prisma, 'u1', 'work')).map((r: any) => r.content);
    expect(workContents).toContain('项目事实乙');
    expect(workContents).toContain('主对话写的工作事实丙');
    expect(workContents).not.toContain('生活记录甲');
    // Cross-domain forget deletes nothing.
    expect(await forgetMemory(prisma, 'u1', { query: '生活记录' }, 'work')).toEqual({ deleted: 0, ids: [] });
    expect(await forgetMemory(prisma, 'u1', { query: '项目事实' }, 'olo')).toEqual({ deleted: 0, ids: [] });
    // Search respects the domain too.
    expect(await searchMemories(prisma, 'u1', '项目事实', 'olo')).toEqual([]);
    expect((await searchMemories(prisma, 'u1', '项目事实', 'work')).length).toBeGreaterThan(0);
  });

  it('rejected candidates store nothing; ask candidates pend until approved', async () => {
    const { prisma, memories, audits } = fakePrisma();
    const rejected = await adjudicateAndSaveMemory(prisma, 'u1', {
      content: '受限内容戊', source: 'olo', domain: 'olo', sensitivity: 'restricted',
    });
    expect(rejected.adjudication).toEqual({ decision: 'reject', reason: 'restricted_sensitivity' });
    expect(memories).toHaveLength(0);

    const asked = await adjudicateAndSaveMemory(prisma, 'u1', {
      content: '低置信感知己', source: 'olo', domain: 'olo', confidence: 0.5,
    });
    expect(asked.adjudication).toEqual({ decision: 'ask', reason: 'low_confidence' });
    expect(asked.memory?.status).toBe('pending');
    // Pending never recalls or searches.
    expect(await memoryInjectionBlock(prisma, 'u1')).not.toContain('低置信感知己');
    expect(await searchMemories(prisma, 'u1', '低置信感知', 'chat')).toEqual([]);
    // Owner approval activates it.
    const approved = await approveMemory(prisma, 'u1', asked.memory!.id);
    expect(approved?.status).toBe('active');
    expect(await memoryInjectionBlock(prisma, 'u1')).toContain('低置信感知己');
    // Every adjudication is audited without the content.
    const actions = audits.map((row: any) => row.action);
    expect(actions).toContain('memory.candidate.rejected');
    expect(actions).toContain('memory.candidate.asked');
    expect(actions).toContain('memory.candidate.approved');
    expect(JSON.stringify(audits)).not.toContain('低置信感知己');
    expect(JSON.stringify(audits)).not.toContain('受限内容戊');
  });

  it('relevance search ranks exact and tag hits with citations', async () => {
    const { prisma } = fakePrisma();
    await saveMemory(prisma, 'u1', { content: '用户住在南京，偏好清淡饮食', tags: ['饮食'] });
    await saveMemory(prisma, 'u1', { content: 'Ocean 使用 pnpm 与 Turborepo', visibility: 'work', domain: 'chat' });
    const hits = await searchMemories(prisma, 'u1', '南京饮食', 'chat');
    expect(hits[0].content).toContain('南京');
    expect(hits[0].citation).toContain('[memory:');
    expect(await searchMemories(prisma, 'u1', '不存在的主题xyz', 'chat')).toEqual([]);
  });
});
