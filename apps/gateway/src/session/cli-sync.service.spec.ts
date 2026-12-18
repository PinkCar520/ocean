import { CliSyncService } from './cli-sync.service';
import { isHiddenCliSyncSession } from './session.service';

function createService(existing: { id: string; spaceId: string } | null = null) {
  const prisma = {
    session: {
      findFirst: jest.fn().mockResolvedValue(existing),
      create: jest.fn((args: { data: Record<string, unknown> }) =>
        Promise.resolve({ id: 'gw-session-1', ...args.data }),
      ),
      update: jest.fn((args: { where: { id: string } }) =>
        Promise.resolve({ id: args.where.id }),
      ),
    },
    message: {
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      createMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    auditLog: { create: jest.fn().mockResolvedValue({ id: 'audit-1' }) },
  };
  const spaceService = {
    requireAccessibleSpace: jest.fn().mockResolvedValue(undefined),
  };
  const service = new CliSyncService(
    Object.assign(prisma, {
      $transaction: async (apply: (tx: typeof prisma) => Promise<unknown>) =>
        apply(prisma),
    }) as never,
    spaceService as never,
  );
  return { service, prisma, spaceService };
}

const snapshot = {
  cliSessionId: 'cli-1',
  title: 'Fix build',
  messages: [
    { role: 'user' as const, content: 'fix it' },
    {
      role: 'assistant' as const,
      content: 'done',
      toolActivity: [{ toolName: 'bash', ok: true }],
    },
  ],
};

describe('CliSyncService.syncSession', () => {
  it('creates a visible cli session in the default work space with whitelisted parts', async () => {
    const { service, prisma, spaceService } = createService();
    const result = await service.syncSession('user-1', snapshot);
    expect(spaceService.requireAccessibleSpace).toHaveBeenCalledWith(
      'user-1',
      'work',
    );
    expect(prisma.session.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: 'user-1',
        spaceId: 'work',
        channel: 'cli',
        cliSessionId: 'cli-1',
        cliSyncEnabled: true,
      }),
      select: { id: true },
    });
    const rows = prisma.message.createMany.mock.calls[0][0].data;
    expect(rows).toHaveLength(2);
    expect(rows[1].parentId).toBe(rows[0].id);
    // Tool activity carries name/outcome only: no input, no output.
    expect(rows[1].parts).toEqual([
      { type: 'text', text: 'done' },
      {
        type: 'tool-invocation',
        toolInvocation: { toolName: 'bash', state: 'result' },
      },
    ]);
    expect(result).toMatchObject({ syncEnabled: true, messageCount: 2 });
    // Audit is metadata only.
    const audit = prisma.auditLog.create.mock.calls[0][0].data;
    expect(audit.action).toBe('cli.session_sync');
    expect(JSON.stringify(audit.inputJson)).not.toContain('fix it');
  });

  it('re-sync replaces the synced copy on the same row', async () => {
    const { service, prisma } = createService({
      id: 'gw-session-1',
      spaceId: 'work',
    });
    await service.syncSession('user-1', snapshot);
    expect(prisma.session.create).not.toHaveBeenCalled();
    expect(prisma.session.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'gw-session-1' },
        data: expect.objectContaining({ cliSyncEnabled: true }),
      }),
    );
    expect(prisma.message.deleteMany).toHaveBeenCalledWith({
      where: { sessionId: 'gw-session-1' },
    });
  });

  it('rejects moving a synced session to another space', async () => {
    const { service } = createService({ id: 'gw-1', spaceId: 'work' });
    await expect(
      service.syncSession('user-1', { ...snapshot, spaceId: 'life' }),
    ).rejects.toThrow('space is fixed');
  });

  it('only ever looks up rows owned by the caller', async () => {
    const { service, prisma } = createService();
    await service.syncSession('user-9', snapshot);
    expect(prisma.session.findFirst).toHaveBeenCalledWith({
      where: { userId: 'user-9', cliSessionId: 'cli-1' },
      select: { id: true, spaceId: true },
    });
  });
});

describe('CliSyncService.disableSync', () => {
  it('removes visibility, deletes the synced copy and resets the title', async () => {
    const { service, prisma } = createService({
      id: 'gw-session-1',
      spaceId: 'work',
    });
    const result = await service.disableSync('user-1', 'cli-1');
    expect(prisma.message.deleteMany).toHaveBeenCalledWith({
      where: { sessionId: 'gw-session-1' },
    });
    expect(prisma.session.update).toHaveBeenCalledWith({
      where: { id: 'gw-session-1' },
      data: expect.objectContaining({
        title: 'CLI session',
        cliSyncEnabled: false,
        cliSyncedAt: null,
      }),
    });
    expect(result).toMatchObject({ syncEnabled: false, existed: true });
  });

  it('is an idempotent no-op when the session was never synced', async () => {
    const { service, prisma } = createService(null);
    await expect(service.disableSync('user-1', 'cli-1')).resolves.toEqual({
      cliSessionId: 'cli-1',
      syncEnabled: false,
      existed: false,
    });
    expect(prisma.message.deleteMany).not.toHaveBeenCalled();
  });
});

describe('CliSyncService.parseSnapshot', () => {
  it('rejects non-whitelisted fields', () => {
    expect(() =>
      CliSyncService.parseSnapshot({
        cliSessionId: 'cli-1',
        title: 't',
        messages: [{ role: 'user', content: 'x', attachments: [] }],
      }),
    ).toThrow('Invalid CLI sync snapshot');
  });

  it('scrubs credential shapes before storage', () => {
    const parsed = CliSyncService.parseSnapshot({
      cliSessionId: 'cli-1',
      title: 'api_key=hunter2hunter2',
      messages: [{ role: 'user', content: 'ocean_sk_1234567890abcdef' }],
    });
    expect(parsed.title).not.toContain('hunter2');
    expect(parsed.messages[0].content).toBe('[redacted]');
  });
});

describe('isHiddenCliSyncSession', () => {
  it('hides only synced CLI rows with sync off', () => {
    expect(
      isHiddenCliSyncSession({ cliSessionId: 'cli-1', cliSyncEnabled: false }),
    ).toBe(true);
    expect(
      isHiddenCliSyncSession({ cliSessionId: 'cli-1', cliSyncEnabled: true }),
    ).toBe(false);
    // Gateway-executed CLI and web sessions are unaffected.
    expect(
      isHiddenCliSyncSession({ cliSessionId: null, cliSyncEnabled: false }),
    ).toBe(false);
    expect(isHiddenCliSyncSession({})).toBe(false);
  });
});
