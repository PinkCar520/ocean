import { SubagentRunsService } from './subagent-runs.service';
describe('Subagent input boundary', () => {
  it('rejects malformed inherited tool selection before child creation', async () => {
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      agentRun: {
        findUnique: jest.fn().mockResolvedValueOnce({ id: 'parent', userId: 'user', status: 'queued', metadata: { toolNames: 'echo' } }).mockResolvedValueOnce(null),
        count: jest.fn().mockResolvedValue(0),
        create: jest.fn(),
      },
    };
    const service = new SubagentRunsService({} as never, {} as never);
    await expect(service.createInTransaction(tx as never, 'parent', 'user', {
      toolCallId: 'call', agent: 'fixture', prompt: 'test',
    })).rejects.toThrow('Invalid parent Run tool scope');
    expect(tx.agentRun.create).not.toHaveBeenCalled();
  });

  it('rejects unbounded or missing child identities before touching persistence', async () => {
    const service = new SubagentRunsService({} as any, {} as any);
    await expect(
      service.create('parent', 'user', {
        toolCallId: '',
        agent: 'a',
        prompt: 'p',
      }),
    ).rejects.toThrow();
    await expect(
      service.create('parent', 'user', {
        toolCallId: 'c',
        agent: 'a',
        prompt: 'x'.repeat(100001),
      }),
    ).rejects.toThrow();
  });

  it('inherits the parent verified session mode without inheriting sessionId (A3)', async () => {
    const parent = {
      id: 'parent', userId: 'user', status: 'queued', parentRunId: null,
      spaceId: 'work', spaceType: 'work', priority: 'interactive', executionToken: null,
      metadata: { sessionId: 's1', interactionMode: 'bypass', interactionModeSource: 'session' },
    };
    const created: any[] = [];
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      agentRun: {
        findUnique: jest.fn().mockResolvedValueOnce(parent).mockResolvedValueOnce(null),
        count: jest.fn().mockResolvedValue(0),
        create: jest.fn(async ({ data }: any) => {
          const row = { id: 'child', createdAt: new Date(), ...data };
          created.push(row);
          return row;
        }),
        update: jest.fn().mockResolvedValue({}),
      },
      runtimeCoreEvent: { findMany: jest.fn().mockResolvedValue([]) },
      skill: { findMany: jest.fn().mockResolvedValue([]) },
      runStep: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn(async ({ data }: any) => ({ id: 'step', createdAt: new Date(), startedAt: new Date(), completedAt: null, ...data })),
      },
      runEvent: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn(async ({ data }: any) => data),
      },
      outboxEvent: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
    };
    const outbox = { enqueueRunRequested: jest.fn().mockResolvedValue(undefined) };
    const permissions = { ensureUserPolicy: jest.fn().mockResolvedValue({}) };
    const service = new SubagentRunsService({} as never, outbox as never, permissions as never);
    await service.createInTransaction(tx as never, 'parent', 'user', {
      toolCallId: 'call', agent: 'fixture', prompt: 'test',
    });
    expect(permissions.ensureUserPolicy).toHaveBeenCalledWith('user');
    expect(created).toHaveLength(1);
    expect(created[0].metadata).toMatchObject({
      interactionMode: 'bypass', interactionModeSource: 'subagent',
    });
    expect(created[0].metadata).not.toHaveProperty('sessionId');
  });
});
