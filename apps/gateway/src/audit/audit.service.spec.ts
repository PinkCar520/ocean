import { AuditService } from './audit.service';

describe('AuditService (Phase 7 7b audit log)', () => {
  const logs: any[] = [];
  const prisma = {
    auditLog: {
      create: jest.fn(async (args: any) => {
        logs.push({ id: `a${logs.length + 1}`, ...args.data });
        return { id: `a${logs.length}` };
      }),
      findMany: jest.fn(async (args: any) =>
        logs.filter((l) => {
          const spaceOk = args.where.spaceId.in.includes(l.spaceId);
          const actorOk = l.actorUserId === args.where.actorUserId;
          return spaceOk && actorOk && (!args.where.action || l.action === args.where.action);
        }),
      ),
    },
    membership: { findMany: jest.fn() },
  } as any;

  const space = {
    requireAccessibleSpace: jest
      .fn()
      .mockResolvedValue({ id: 'work', type: 'work' }),
  } as any;
  const service = new AuditService(prisma, space);

  beforeEach(() => {
    logs.length = 0;
    jest.clearAllMocks();
  });

  it('records a tool execution with full provenance', async () => {
    await service.record({
      actorUserId: 'u1',
      action: 'tool.execute',
      spaceId: 'work',
      runId: 'r1',
      toolName: 'fs.write',
      inputJson: { path: '/tmp/x', content: 'hi' },
      authorization: 'approval',
    });
    expect(logs[0].actorUserId).toBe('u1');
    expect(logs[0].action).toBe('tool.execute');
    expect(logs[0].spaceId).toBe('work');
    expect(logs[0].inputJson).toEqual({ path: '/tmp/x', content: 'hi' });
    expect(logs[0].authorization).toBe('approval');
  });

  it('lists only the caller own actor and accessible spaces', async () => {
    prisma.membership.findMany.mockResolvedValue([
      { spaceId: 'work' },
      { spaceId: 'code' },
    ]);
    logs.push(
      { id: 'a1', actorUserId: 'u1', spaceId: 'work', action: 'tool.execute' },
      { id: 'a2', actorUserId: 'u2', spaceId: 'work', action: 'tool.execute' },
      {
        id: 'a3',
        actorUserId: 'u1',
        spaceId: 'life-other',
        action: 'tool.execute',
      },
    );
    const result = await service.list('u1');
    expect(result).toHaveLength(1);
    expect(result[0].id).toBe('a1');
  });

  it('enforces accessible space for explicit spaceId filter', async () => {
    space.requireAccessibleSpace.mockRejectedValueOnce(new Error('403'));
    await expect(service.list('u1', { spaceId: 'secret' })).rejects.toThrow(
      '403',
    );
    expect(space.requireAccessibleSpace).toHaveBeenCalledWith('u1', 'secret');
  });

  it('caps limit between 1 and 200', async () => {
    prisma.membership.findMany.mockResolvedValue([]);
    await service.list('u1', { limit: 9999 });
    expect(prisma.auditLog.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ take: 200 }),
    );
    await service.list('u1', { limit: -5 });
    expect(prisma.auditLog.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ take: 1 }),
    );
  });
});

describe('AuditService action filter (classifier observability, #206)', () => {
  it('filters by action within own spaces', async () => {
    const rows = [
      { id: 'c1', actorUserId: 'u1', spaceId: 'work', action: 'permission.auto_classifier' },
      { id: 't1', actorUserId: 'u1', spaceId: 'work', action: 'tool.execute' },
    ];
    const prisma = {
      auditLog: { findMany: jest.fn(async (args: any) => rows.filter(r => r.actorUserId === args.where.actorUserId && args.where.spaceId.in.includes(r.spaceId) && (!args.where.action || r.action === args.where.action))) },
      membership: { findMany: jest.fn(async () => [{ spaceId: 'work' }]) },
    } as any;
    const svc = new AuditService(prisma, undefined);
    const out = await svc.list('u1', { action: 'permission.auto_classifier' });
    expect(out.map((r: any) => r.id)).toEqual(['c1']);
  });
});

describe('AuditService escalation records (unified entry phase one)', () => {
  it('records model escalation and user correction as metadata only', async () => {
    const rows: any[] = [];
    const prisma = {
      auditLog: {
        create: jest.fn(async (args: any) => { rows.push(args.data); return { id: 'e1' }; }),
        findMany: jest.fn(async () => rows),
      },
      membership: { findMany: jest.fn(async () => [{ spaceId: 'work' }]) },
    } as any;
    const space = { requireAccessibleSpace: jest.fn(async () => ({ id: 'work' })) } as any;
    const svc = new AuditService(prisma, space);
    await svc.recordEscalation('u1', 'work', {
      kind: 'escalate', from: 'chat', to: 'work', trigger: 'model',
      sessionId: 's1', runId: 'r1', toolName: 'web_search',
    });
    await svc.recordEscalation('u1', 'work', {
      kind: 'pullback', from: 'work', to: 'chat', trigger: 'user', sessionId: 's1', runId: 'r1',
    });
    expect(rows[0].action).toBe('conversation.escalation');
    // 2.1: escalation writes also fill the AuditLog.sessionId column.
    expect(rows[0].sessionId).toBe('s1');
    expect(rows[1].sessionId).toBe('s1');
    expect(rows[0].inputJson).toEqual({
      kind: 'escalate', from: 'chat', to: 'work', trigger: 'model', sessionId: 's1',
    });
    expect(rows[1].authorization).toBe('user-correction');
    expect(JSON.stringify(rows)).not.toContain('userMessage');
  });

  it('rejects recording into an inaccessible space', async () => {
    const prisma = { auditLog: { create: jest.fn() }, membership: { findMany: jest.fn() } } as any;
    const space = { requireAccessibleSpace: jest.fn(async () => { throw new Error('403'); }) } as any;
    const svc = new AuditService(prisma, space);
    await expect(svc.recordEscalation('u1', 'secret', {
      kind: 'prompt', from: 'chat', to: 'work', trigger: 'user',
    })).rejects.toThrow('403');
    expect(prisma.auditLog.create).not.toHaveBeenCalled();
  });

  it('records local run audit with classifier and escalation reuse', async () => {
    const rows: any[] = [];
    const prisma = {
      auditLog: { create: jest.fn(async (args: any) => { rows.push(args.data); return { id: 'x' }; }) },
      membership: { findMany: jest.fn() },
      session: {
        findFirst: jest.fn(async () => ({ id: 's1', userId: 'u1', spaceId: 'work' })),
        update: jest.fn(async () => ({})),
      },
    } as any;
    const space = { requireAccessibleSpace: jest.fn(async () => ({ id: 'work' })) } as any;
    const svc = new AuditService(prisma, space);
    const result = await svc.recordLocalRun('u1', 'work', {
      sessionId: 's1', runId: 'local-1',
      events: [
        { kind: 'run-started', model: 'deepseek-flash', priceTier: 'offPeak',
          permissionMode: 'auto', sandboxAvailable: true, toolCount: 11,
          delegateTask: false, delegationError: 'ENOTDIR: not a directory' },
        { kind: 'classifier', toolName: 'bash', outcome: 'allow', reason: 'ok',
          latencyMs: 10, stage: 1, paused: false, consecutiveBlocks: 0, totalBlocks: 0 },
        { kind: 'tool', toolName: 'bash', ok: true },
        { kind: 'approval', toolName: 'file_write', approved: false },
        { kind: 'run-completed', model: 'deepseek-flash', priceTier: 'offPeak' },
      ],
    });
    expect(result.recorded).toBe(5);
    expect(rows.map((r) => r.action)).toEqual([
      'local.run', 'conversation.escalation', 'permission.auto_classifier',
      'local.tool_execution', 'local.approval', 'local.run',
    ]);
    expect(rows[0].inputJson).toMatchObject({
      delegateTask: false, delegationError: 'ENOTDIR: not a directory',
    });
    expect(rows[2].inputJson).toMatchObject({ outcome: 'allow', source: 'desktop-local' });
    expect(rows.every((r) => r.sessionId === 's1' && r.runId === 'local-1')).toBe(true);
    // #3: ownership checked and updatedAt touched for sidebar ordering.
    expect(prisma.session.findFirst).toHaveBeenCalledWith({
      where: { id: 's1' },
      select: { id: true, userId: true, spaceId: true },
    });
    expect(prisma.session.update).toHaveBeenCalledWith({
      where: { id: 's1' }, data: { updatedAt: expect.any(Date) },
    });
  });

  it('rejects a local run reported for another user session (#3)', async () => {
    const prisma = {
      auditLog: { create: jest.fn() },
      membership: { findMany: jest.fn() },
      session: {
        findFirst: jest.fn(async () => ({ id: 'other-session', userId: 'u2', spaceId: 'work' })),
        update: jest.fn(),
      },
    } as any;
    const space = { requireAccessibleSpace: jest.fn(async () => ({ id: 'work' })) } as any;
    const svc = new AuditService(prisma, space);
    await expect(svc.recordLocalRun('u1', 'work', {
      sessionId: 'other-session', runId: 'local-2',
      events: [{ kind: 'run-started', toolCount: 1 }],
    })).rejects.toThrow('does not belong');
    expect(prisma.auditLog.create).not.toHaveBeenCalled();
    expect(prisma.session.update).not.toHaveBeenCalled();
  });

  it('records a pure local session the Gateway has never seen', async () => {
    const rows: any[] = [];
    const prisma = {
      auditLog: { create: jest.fn(async (args: any) => { rows.push(args.data); return { id: 'x' }; }) },
      membership: { findMany: jest.fn() },
      session: {
        findFirst: jest.fn(async () => null),
        update: jest.fn(),
      },
    } as any;
    const space = { requireAccessibleSpace: jest.fn(async () => ({ id: 'work' })) } as any;
    const svc = new AuditService(prisma, space);
    const result = await svc.recordLocalRun('u1', 'work', {
      sessionId: 'local-only-session', runId: 'local-3',
      events: [{ kind: 'run-started', toolCount: 0 }, { kind: 'run-completed' }],
    });
    expect(result.recorded).toBe(2);
    expect(rows.every((r) => r.sessionId === 'local-only-session')).toBe(true);
    expect(prisma.session.update).not.toHaveBeenCalled();
  });

  it('records a local run without a sessionId', async () => {
    const rows: any[] = [];
    const prisma = {
      auditLog: { create: jest.fn(async (args: any) => { rows.push(args.data); return { id: 'x' }; }) },
      membership: { findMany: jest.fn() },
      session: { findFirst: jest.fn(), update: jest.fn() },
    } as any;
    const space = { requireAccessibleSpace: jest.fn(async () => ({ id: 'work' })) } as any;
    const svc = new AuditService(prisma, space);
    const result = await svc.recordLocalRun('u1', 'work', {
      runId: 'local-4',
      events: [{ kind: 'run-completed' }],
    });
    expect(result.recorded).toBe(1);
    expect(rows[0].sessionId).toBeNull();
    expect(prisma.session.findFirst).not.toHaveBeenCalled();
  });
});
