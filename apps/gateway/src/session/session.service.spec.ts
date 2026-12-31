import { SessionService } from './session.service';

function createService() {
  const prisma = {
    message: {
      findMany: jest.fn().mockResolvedValue([]),
      createMany: jest.fn().mockResolvedValue({ count: 0 }),
      findFirst: jest.fn((): Promise<{ id: string } | null> =>
        Promise.resolve({ id: 'previous-message' }),
      ),
      create: jest.fn((args: { data: Record<string, unknown> }) => {
        void args;
        return Promise.resolve({ id: 'new-message' });
      }),
    },
    knowledgeProject: {
      findFirst: jest.fn().mockResolvedValue({ id: 'project-1' }),
    },
    session: {
      findFirst: jest.fn().mockResolvedValue(null),
      findUnique: jest
        .fn()
        .mockResolvedValue({ userId: 'user-1', spaceId: 'work' }),
      update: jest.fn().mockResolvedValue({}),
      findMany: jest.fn().mockResolvedValue([]),
      create: jest.fn((args: { data: Record<string, unknown> }) =>
        Promise.resolve({ id: 'session-new', ...args.data }),
      ),
    },
    workspace: {
      findFirst: jest.fn().mockResolvedValue({
        id: 'ws-1',
        name: 'Project Workspace',
      }),
    },
    codeRepository: {
      findUnique: jest.fn().mockResolvedValue({
        id: 'repo-1',
        name: 'ocean',
        defaultBranch: 'main',
        spaceId: 'code',
      }),
    },
    membership: {
      findMany: jest.fn().mockResolvedValue([
        { spaceId: 'work' },
        { spaceId: 'life-user-1' },
      ]),
    },
    auditLog: {
      create: jest.fn().mockResolvedValue({ id: 'audit-1' }),
      findFirst: jest.fn().mockResolvedValue(null),
    },
  };
  const spaceService = {
    assertAccess: jest.fn().mockResolvedValue(undefined),
    requireAccessibleSpace: jest.fn().mockResolvedValue(undefined),
  };
  return {
    service: new SessionService(
      Object.assign(prisma, {
        $transaction: async (apply: (tx: typeof prisma) => Promise<unknown>) =>
          apply(prisma),
      }) as never,
      spaceService as never,
    ),
    prisma,
    spaceService,
  };
}

describe('SessionService.addMessage', () => {
  it('preserves an explicit null parent for a new conversation branch', async () => {
    const { service, prisma } = createService();

    await service.addMessage('session-1', {
      role: 'user',
      content: 'start a new branch',
      parentId: null,
    });

    expect(prisma.message.findFirst).not.toHaveBeenCalled();
    expect(
      prisma.message.create.mock.calls[0]?.[0].data.parentId,
    ).toBeUndefined();
  });

  it('rejects a missing explicit parent in the write transaction without updating the session', async () => {
    const { service, prisma } = createService();
    prisma.message.findFirst.mockResolvedValueOnce(null);
    await expect(service.addMessage('session-1', {
      role: 'user', content: 'continue on an old branch', parentId: 'old-parent',
    })).rejects.toThrow('Parent message is not in this session.');
    expect(prisma.message.findFirst).toHaveBeenCalledWith({
      where: { id: 'old-parent', sessionId: 'session-1' }, select: { id: true },
    });
    expect(prisma.message.create).not.toHaveBeenCalled();
    expect(prisma.session.update).not.toHaveBeenCalled();
  });

  it('uses the latest message as parent when no parent is provided', async () => {
    const { service, prisma } = createService();

    await service.addMessage('session-1', {
      role: 'user',
      content: 'continue',
    });

    expect(prisma.message.findFirst).toHaveBeenCalled();
    expect(prisma.message.create.mock.calls[0]?.[0].data.parentId).toBe(
      'previous-message',
    );
  });
});

describe('SessionService.createSession workspace binding (2.1)', () => {
  it('stores a local binding when created with a workspaceId', async () => {
    const { service, prisma } = createService();

    const created = await service.createSession(
      'user-1',
      'desktop',
      'New Chat',
      undefined,
      'work',
      'ws-1',
    );

    expect(prisma.workspace.findFirst).toHaveBeenCalledWith({
      where: { id: 'ws-1', userId: 'user-1', status: 'active' },
      select: { id: true, name: true },
    });
    expect(prisma.session.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: 'user-1',
        spaceId: 'work',
        workspaceId: 'ws-1',
        bindingRepositoryId: null,
        bindingEnvironment: 'local',
        bindingBranch: 'main',
        boundAt: expect.any(Date),
      }),
    });
    expect(created.binding).toEqual(
      expect.objectContaining({
        environment: 'local',
        workspaceId: 'ws-1',
        label: 'Project Workspace',
        branch: 'main',
        branchVerified: false,
      }),
    );
  });

  it('creates an unbound session without a workspaceId', async () => {
    const { service, prisma } = createService();

    const created = await service.createSession('user-1', 'web', 'New Chat');

    expect(prisma.session.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        workspaceId: null,
        bindingEnvironment: null,
        bindingBranch: null,
        boundAt: null,
      }),
    });
    expect(created.binding).toBeNull();
  });

  it('binds a cloud repository atomically when the draft picked one', async () => {
    const { service, prisma } = createService();

    const created = await service.createSession(
      'user-1',
      'web',
      'New Chat',
      undefined,
      'work',
      undefined,
      undefined,
      { executionEnvironment: 'cloud', repositoryId: 'repo-1' },
    );

    expect(prisma.codeRepository.findUnique).toHaveBeenCalledWith({
      where: { id: 'repo-1' },
      select: { id: true, name: true, defaultBranch: true, spaceId: true },
    });
    // One insert carries session + binding; audit rides the same tx.
    expect(prisma.session.create).toHaveBeenCalledTimes(1);
    expect(prisma.session.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        workspaceId: null,
        bindingRepositoryId: 'repo-1',
        bindingEnvironment: 'cloud',
        bindingBranch: 'main',
        bindingBranchVerified: true,
        boundAt: expect.any(Date),
      }),
    });
    expect(prisma.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: 'conversation.workspace_binding',
        sessionId: 'session-new',
        inputJson: expect.objectContaining({
          kind: 'bind',
          environment: 'cloud',
          repositoryId: 'repo-1',
          branch: 'main',
        }),
      }),
    });
    expect(created.binding).toEqual(
      expect.objectContaining({
        environment: 'cloud',
        repositoryId: 'repo-1',
        label: 'ocean',
        branch: 'main',
        branchVerified: true,
      }),
    );
  });

  it('honours a draft branch and marks it unverified off the default', async () => {
    const { service, prisma } = createService();

    const created = await service.createSession(
      'user-1', 'web', 'New Chat', undefined, 'work', undefined, 'feat/x',
      { repositoryId: 'repo-1' },
    );

    expect(prisma.session.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        bindingBranch: 'feat/x',
        bindingBranchVerified: false,
      }),
    });
    expect(created.binding).toEqual(
      expect.objectContaining({ branch: 'feat/x', branchVerified: false }),
    );
  });

  it('creates no session when the draft repository is missing or inaccessible', async () => {
    const missing = createService();
    missing.prisma.codeRepository.findUnique.mockResolvedValue(null);
    await expect(
      missing.service.createSession(
        'user-1', 'web', 'New Chat', undefined, 'work', undefined, undefined,
        { repositoryId: 'repo-gone' },
      ),
    ).rejects.toThrow('Repository repo-gone not found');
    expect(missing.prisma.session.create).not.toHaveBeenCalled();

    const denied = createService();
    const { ForbiddenException } = await import('@nestjs/common');
    denied.spaceService.requireAccessibleSpace
      .mockResolvedValueOnce(undefined) // session space
      .mockRejectedValueOnce(new ForbiddenException());
    await expect(
      denied.service.createSession(
        'user-1', 'web', 'New Chat', undefined, 'work', undefined, undefined,
        { repositoryId: 'repo-1' },
      ),
    ).rejects.toThrow('User has no access to space code');
    expect(denied.prisma.session.create).not.toHaveBeenCalled();
  });

  it('rejects binding both a workspace and a repository, or a repository locally', async () => {
    const { service, prisma } = createService();

    await expect(
      service.createSession(
        'user-1', 'desktop', 'New Chat', undefined, 'work', 'ws-1', undefined,
        { repositoryId: 'repo-1' },
      ),
    ).rejects.toThrow('cannot bind both');
    await expect(
      service.createSession(
        'user-1', 'desktop', 'New Chat', undefined, 'work', undefined,
        undefined,
        { executionEnvironment: 'local', repositoryId: 'repo-1' },
      ),
    ).rejects.toThrow('cannot be bound to a local session');
    expect(prisma.session.create).not.toHaveBeenCalled();
  });

  it('does not attach another user’s Workspace', async () => {
    const { service, prisma } = createService();
    prisma.workspace.findFirst.mockResolvedValue(null);

    await expect(
      service.createSession(
        'user-1',
        'desktop',
        'New Chat',
        undefined,
        'work',
        'ws-other',
      ),
    ).rejects.toThrow('Workspace ws-other not found');
    expect(prisma.session.create).not.toHaveBeenCalled();
  });

  it('does not allow a local workspace to be attached to a Life session', async () => {
    const { service, prisma } = createService();

    await expect(
      service.createSession(
        'user-1',
        'desktop',
        'New Chat',
        undefined,
        'life',
        'ws-1',
      ),
    ).rejects.toThrow(
      'A local workspace can only be attached to a Work session',
    );
    expect(prisma.session.create).not.toHaveBeenCalled();
  });

  it('returns the binding summary in the session list', async () => {
    const { service, prisma } = createService();
    prisma.session.findMany.mockResolvedValue([
      {
        id: 'session-1',
        title: 'Review repository',
        channel: 'desktop',
        status: 'active',
        activeSkillId: null,
        pinned: false,
        projectId: null,
        spaceId: 'work',
        workspaceId: null,
        bindingRepositoryId: 'repo-1',
        bindingEnvironment: 'cloud',
        bindingBranch: 'feat/x',
        boundAt: new Date('2026-12-18T07:00:00.000Z'),
        workspace: null,
        bindingRepository: {
          id: 'repo-1',
          name: 'ocean',
          defaultBranch: 'main',
        },
        updatedAt: new Date('2026-01-01T00:00:00.000Z'),
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
        _count: { messages: 1 },
      },
      {
        id: 'session-2',
        title: 'Plain chat',
        channel: 'web',
        status: 'active',
        activeSkillId: null,
        pinned: false,
        projectId: null,
        spaceId: 'work',
        workspaceId: null,
        bindingRepositoryId: null,
        bindingEnvironment: null,
        bindingBranch: null,
        boundAt: null,
        workspace: null,
        bindingRepository: null,
        updatedAt: new Date('2026-01-01T00:00:00.000Z'),
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
        _count: { messages: 0 },
      },
    ]);

    const sessions = await service.getSessions('user-1', 'work');

    expect(sessions[0]).toEqual(
      expect.objectContaining({
        id: 'session-1',
        binding: { environment: 'cloud', label: 'ocean', branch: 'feat/x' },
      }),
    );
    expect(sessions[0]).not.toHaveProperty('scene');
    expect(sessions[1]?.binding).toBeNull();
  });
});

describe('SessionService.getSessionById binding + scene (2.1 刷新恢复)', () => {
  const boundSession = {
    id: 'session-1',
    userId: 'user-1',
    spaceId: 'work',
    title: 'Bound',
    channel: 'web',
    status: 'active',
    workspaceId: null,
    bindingRepositoryId: 'repo-1',
    bindingEnvironment: 'cloud',
    bindingBranch: 'main',
    boundAt: new Date('2026-12-18T07:00:00.000Z'),
    workspace: null,
    bindingRepository: { id: 'repo-1', name: 'ocean', defaultBranch: 'main' },
  };

  it('GET returns binding and scene derived from the latest escalation', async () => {
    const { service, prisma } = createService();
    prisma.session.findFirst.mockResolvedValue(boundSession);
    prisma.auditLog.findFirst.mockResolvedValue({
      inputJson: { kind: 'escalate' },
    });

    const session = await service.getSessionById('session-1', 'user-1');

    expect(session.binding).toEqual(
      expect.objectContaining({
        environment: 'cloud',
        repositoryId: 'repo-1',
        label: 'ocean',
        branch: 'main',
      }),
    );
    expect(session.scene).toBe('work');
    expect(prisma.auditLog.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { sessionId: 'session-1', action: 'conversation.escalation' },
      }),
    );
  });

  it('scene falls back to chat after pullback, and with no record', async () => {
    const { service, prisma } = createService();
    prisma.session.findFirst.mockResolvedValue(boundSession);

    prisma.auditLog.findFirst.mockResolvedValue({
      inputJson: { kind: 'pullback' },
    });
    await expect(
      service.getSessionById('session-1', 'user-1'),
    ).resolves.toEqual(expect.objectContaining({ scene: 'chat' }));

    prisma.auditLog.findFirst.mockResolvedValue(null);
    await expect(
      service.getSessionById('session-1', 'user-1'),
    ).resolves.toEqual(expect.objectContaining({ scene: 'chat' }));
  });

  it('仓库删除后 GET 返回 stale', async () => {
    const { service, prisma } = createService();
    prisma.session.findFirst.mockResolvedValue({
      ...boundSession,
      bindingRepositoryId: null, // FK SetNull
      bindingRepository: null,
    });

    const session = await service.getSessionById('session-1', 'user-1');

    expect(session.binding).toEqual({
      environment: 'cloud',
      branch: 'main',
      boundAt: '2026-12-18T07:00:00.000Z',
      stale: true,
    });
  });
});

describe('SessionService.forkSession binding inheritance (2.1)', () => {
  it('fork 继承绑定四字段并审计 bind via fork', async () => {
    const { service, prisma } = createService();
    const boundAt = new Date('2026-12-18T07:00:00.000Z');
    prisma.session.findFirst.mockResolvedValue({
      id: 'session-1',
      userId: 'user-1',
      spaceId: 'work',
      title: 'Bound',
      channel: 'web',
      status: 'active',
      workspaceId: null,
      bindingRepositoryId: 'repo-1',
      bindingEnvironment: 'cloud',
      bindingBranch: 'feat/x',
      boundAt,
      workspace: null,
      bindingRepository: {
        id: 'repo-1',
        name: 'ocean',
        defaultBranch: 'main',
      },
    });
    prisma.session.create.mockImplementation(
      (args: { data: Record<string, unknown> }) =>
        Promise.resolve({ id: 'fork-1', ...args.data }),
    );

    const fork = await service.forkSession('session-1', 'user-1');

    expect(prisma.session.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        workspaceId: null,
        bindingRepositoryId: 'repo-1',
        bindingEnvironment: 'cloud',
        bindingBranch: 'feat/x',
        boundAt,
      }),
    });
    expect(prisma.auditLog.create).toHaveBeenCalledTimes(1);
    expect(prisma.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: 'conversation.workspace_binding',
        spaceId: 'work',
        sessionId: 'fork-1',
        inputJson: {
          kind: 'bind',
          environment: 'cloud',
          repositoryId: 'repo-1',
          branch: 'feat/x',
          sessionId: 'fork-1',
          via: 'fork',
        },
      }),
    });
    expect(fork.binding).toEqual(
      expect.objectContaining({ environment: 'cloud', label: 'ocean' }),
    );
  });

  it('fork 未绑定会话不写 binding 审计', async () => {
    const { service, prisma } = createService();
    prisma.session.findFirst.mockResolvedValue({
      id: 'session-1',
      userId: 'user-1',
      spaceId: 'work',
      title: 'Plain',
      channel: 'web',
      status: 'active',
      workspaceId: null,
      bindingRepositoryId: null,
      bindingEnvironment: null,
      bindingBranch: null,
      boundAt: null,
      workspace: null,
      bindingRepository: null,
    });
    prisma.session.create.mockImplementation(
      (args: { data: Record<string, unknown> }) =>
        Promise.resolve({ id: 'fork-1', ...args.data }),
    );

    const fork = await service.forkSession('session-1', 'user-1');

    expect(prisma.auditLog.create).not.toHaveBeenCalled();
    expect(fork.binding).toBeNull();
  });
});

describe('SessionService conversation metadata', () => {
  it('persists pins and projects after checking the session and project scope', async () => {
    const { service, prisma } = createService();
    await service.updateSession('session-1', 'user-1', { pinned: true, projectId: 'project-1' });

    expect(prisma.knowledgeProject.findFirst).toHaveBeenCalledWith({
      where: { id: 'project-1', spaceId: 'work', OR: [{ isPublic: true }, { userId: 'user-1' }] },
      select: { id: true },
    });
    expect(prisma.session.update).toHaveBeenCalledWith({
      where: { id: 'session-1' },
      data: { pinned: true, projectId: 'project-1', updatedAt: expect.any(Date) },
    });
  });

  it('rejects updates by another user and projects outside the accessible space', async () => {
    const { service, prisma } = createService();
    prisma.knowledgeProject.findFirst.mockResolvedValue(null);
    await expect(service.updateSession('session-1', 'user-2', { pinned: true })).rejects.toThrow('does not belong');
    await expect(service.updateSession('session-1', 'user-1', { projectId: 'other-project' })).rejects.toThrow('unavailable');
    expect(prisma.session.update).not.toHaveBeenCalled();
  });
});

describe('SessionService CLI sync visibility (2.7)', () => {
  it('excludes sync-off CLI sessions from the unified list and annotates synced rows', async () => {
    const { service, prisma } = createService();
    prisma.session.findMany.mockResolvedValue([
      {
        id: 'gw-1', title: 'CLI work', channel: 'cli', status: 'active',
        activeSkillId: null, pinned: false, projectId: null, spaceId: 'work',
        workspaceId: null, bindingRepositoryId: null, bindingEnvironment: null,
        bindingBranch: null, bindingBranchVerified: false, boundAt: null,
        workspace: null, bindingRepository: null,
        cliSessionId: 'cli-1', cliSyncEnabled: true,
        cliSyncedAt: new Date('2026-12-19T00:00:00Z'),
        updatedAt: new Date(), createdAt: new Date(),
        _count: { messages: 3 },
      },
    ]);
    const rows = await service.getSessions('user-1', 'work');
    expect(prisma.session.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          NOT: { channel: 'cli', cliSyncEnabled: false },
        }),
      }),
    );
    expect(rows[0]).toMatchObject({
      channel: 'cli',
      cliSync: { enabled: true },
      messageCount: 3,
    });
  });

  it('treats a sync-off CLI session as not found by id and for messages', async () => {
    const { service, prisma } = createService();
    prisma.session.findFirst.mockResolvedValue({
      id: 'gw-1', userId: 'user-1', spaceId: 'work',
      cliSessionId: 'cli-1', cliSyncEnabled: false,
      workspace: null, bindingRepository: null,
    });
    await expect(service.getSessionById('gw-1', 'user-1')).rejects.toThrow(
      'not found',
    );
    prisma.session.findUnique.mockResolvedValue({
      userId: 'user-1', spaceId: 'work',
      cliSessionId: 'cli-1', cliSyncEnabled: false,
    });
    await expect(service.getMessages('gw-1', 'user-1')).rejects.toThrow(
      'not found',
    );
  });
});

describe('SessionService unified list (spaceId=all)', () => {
  it('scopes the unified list to spaces the caller belongs to', async () => {
    const { service, prisma } = createService();
    prisma.session.findMany.mockResolvedValue([]);
    await service.getSessions('user-1', 'all');
    expect(prisma.membership.findMany).toHaveBeenCalledWith({
      where: { userId: 'user-1', status: 'active' },
      select: { spaceId: true },
    });
    expect(prisma.session.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          userId: 'user-1',
          spaceId: { in: ['work', 'life-user-1'] },
        }),
      }),
    );
  });
});

describe('SessionService fork of synced CLI session (#1) + stamps (#2/#3)', () => {
  const baseSource = {
    id: 'session-1', userId: 'user-1', spaceId: 'work', status: 'active',
    workspaceId: null, bindingRepositoryId: null, bindingEnvironment: null,
    bindingBranch: null, bindingBranchVerified: false, boundAt: null,
    workspace: null, bindingRepository: null,
  };

  it('synced source forks to a continuable web session with cli fields cleared', async () => {
    const { service, prisma } = createService();
    prisma.session.findFirst.mockResolvedValue({
      ...baseSource, title: 'CLI work', channel: 'cli',
      cliSessionId: 'cli-1', cliSyncEnabled: true,
      cliSyncedAt: new Date('2026-12-19T00:00:00Z'),
      permissionMode: 'manual', executionEnvironment: 'local',
    });
    prisma.session.create.mockImplementation(
      (args: { data: Record<string, unknown> }) =>
        Promise.resolve({ id: 'fork-1', ...args.data }),
    );
    const fork = await service.forkSession('session-1', 'user-1');
    expect(prisma.session.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        title: 'CLI work (Fork)', channel: 'web',
        cliSessionId: null, cliSyncEnabled: false, cliSyncedAt: null,
        permissionMode: 'manual', executionEnvironment: null,
      }),
    });
    expect(fork).toMatchObject({ title: 'CLI work (Fork)', channel: 'web' });
  });

  it('non-synced source keeps title and channel (regression)', async () => {
    const { service, prisma } = createService();
    prisma.session.findFirst.mockResolvedValue({
      ...baseSource, title: 'Plain', channel: 'web',
      cliSessionId: null, cliSyncEnabled: false, cliSyncedAt: null,
      permissionMode: 'auto', executionEnvironment: 'local',
    });
    prisma.session.create.mockImplementation(
      (args: { data: Record<string, unknown> }) =>
        Promise.resolve({ id: 'fork-1', ...args.data }),
    );
    await service.forkSession('session-1', 'user-1');
    expect(prisma.session.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        title: 'Plain', channel: 'web',
        permissionMode: 'auto', executionEnvironment: null,
      }),
    });
  });

  it('createSession stamps permissionMode/executionEnvironment and list exposes them', async () => {
    const { service, prisma } = createService();
    prisma.session.create.mockImplementation(
      (args: { data: Record<string, unknown> }) =>
        Promise.resolve({ id: 's-new', ...args.data }),
    );
    await service.createSession(
      'user-1', 'web', 'New Chat', undefined, 'work', undefined, undefined,
      { permissionMode: 'manual', executionEnvironment: 'local' },
    );
    expect(prisma.session.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        permissionMode: 'manual', executionEnvironment: 'local',
      }),
    });
    await expect(service.createSession(
      'user-1', 'web', 'New Chat', undefined, 'work', undefined, undefined,
      { permissionMode: 'yolo' as never },
    )).rejects.toThrow('Invalid permission mode');

    prisma.session.findMany.mockResolvedValue([{
      id: 's-new', title: 'T', channel: 'web', status: 'active',
      activeSkillId: null, pinned: false, projectId: null, spaceId: 'work',
      workspaceId: null, bindingRepositoryId: null, bindingEnvironment: null,
      bindingBranch: null, bindingBranchVerified: false, boundAt: null,
      workspace: null, bindingRepository: null,
      cliSessionId: null, cliSyncEnabled: false, cliSyncedAt: null,
      permissionMode: 'manual', executionEnvironment: 'local',
      updatedAt: new Date(), createdAt: new Date(), _count: { messages: 0 },
    }]);
    const rows = await service.getSessions('user-1', 'work');
    expect(rows[0]).toMatchObject({
      permissionMode: 'manual', executionEnvironment: 'local',
    });
  });

  it('updateSession persists a permissionMode switch', async () => {
    const { service, prisma } = createService();
    await service.updateSession('session-1', 'user-1', { permissionMode: 'auto' });
    expect(prisma.session.update).toHaveBeenCalledWith({
      where: { id: 'session-1' },
      data: { permissionMode: 'auto', updatedAt: expect.any(Date) },
    });
  });
});

describe('SessionService side chats (docs/specs/workspace-panels.md)', () => {
  const parent = {
    id: 'main-1', spaceId: 'work', kind: 'main',
    executionEnvironment: 'cloud', cliSessionId: null,
    cliSyncEnabled: false, permissionMode: 'manual',
  };

  it('creates a persisted side chat owned by the main session', async () => {
    const { service, prisma } = createService();
    prisma.session.findFirst.mockResolvedValue(parent);
    const created = await service.createSideChat('main-1', 'user-1', {
      title: '这段代码什么意思',
    });
    expect(prisma.session.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: 'user-1', kind: 'side-chat', parentSessionId: 'main-1',
        spaceId: 'work', executionEnvironment: 'cloud',
        memoryEnabled: false, title: '这段代码什么意思',
      }),
    });
    expect(created).toMatchObject({
      kind: 'side-chat', parentSessionId: 'main-1', messageCount: 0,
    });
  });

  it('rejects nesting, local parents, synced parents and foreign parents', async () => {
    const { service, prisma } = createService();
    prisma.session.findFirst.mockResolvedValue({ ...parent, kind: 'side-chat' });
    await expect(service.createSideChat('side-1', 'user-1'))
      .rejects.toThrow('cannot own side chats');
    prisma.session.findFirst.mockResolvedValue({
      ...parent, executionEnvironment: 'local',
    });
    await expect(service.createSideChat('main-1', 'user-1'))
      .rejects.toThrow('local host');
    prisma.session.findFirst.mockResolvedValue({
      ...parent, cliSessionId: 'cli-1', cliSyncEnabled: true,
    });
    await expect(service.createSideChat('main-1', 'user-1'))
      .rejects.toThrow('read-only');
    prisma.session.findFirst.mockResolvedValue(null);
    await expect(service.createSideChat('nope', 'user-1'))
      .rejects.toThrow('not found');
    expect(prisma.session.create).not.toHaveBeenCalled();
  });

  it('lists only the main session side chats in creation order', async () => {
    const { service, prisma } = createService();
    prisma.session.findFirst.mockResolvedValue(parent);
    prisma.session.findMany.mockResolvedValue([{
      id: 'side-1', title: 'q', kind: 'side-chat',
      parentSessionId: 'main-1', createdAt: new Date(1),
      updatedAt: new Date(2), _count: { messages: 2 },
    }]);
    const rows = await service.listSideChats('main-1', 'user-1');
    expect(prisma.session.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          userId: 'user-1', kind: 'side-chat', parentSessionId: 'main-1',
        }),
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      }));
    expect(rows).toEqual([expect.objectContaining({
      id: 'side-1', messageCount: 2,
    })]);
  });

  it('keeps side chats out of the main session list', async () => {
    const { service, prisma } = createService();
    await service.getSessions('user-1', 'work');
    expect(prisma.session.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ kind: 'main' }),
      }));
  });
});

describe('SessionService reliability (docs/specs/session-reliability.md)', () => {
  const row = (patch: Record<string, unknown> = {}) => ({
    id: 's-1', title: 'Alpha', channel: 'web', status: 'active',
    activeSkillId: null, pinned: false, projectId: null, spaceId: 'work',
    workspaceId: 'ws-1', bindingRepositoryId: null,
    bindingEnvironment: 'local', bindingBranch: null,
    bindingBranchVerified: false, boundAt: null,
    workspace: {
      id: 'ws-1', status: 'active',
      roots: [{ role: 'primary', path: '/work/project' }],
    },
    bindingRepository: null,
    cliSessionId: null, cliSyncEnabled: false, cliSyncedAt: null,
    permissionMode: 'auto', executionEnvironment: 'local',
    memoryEnabled: true,
    updatedAt: new Date(), createdAt: new Date(),
    _count: { messages: 2 },
    ...patch,
  });

  it('list rows carry workspacePath; unbound and stale bindings are null', async () => {
    const { service, prisma } = createService();
    prisma.session.findMany.mockResolvedValue([
      row(),
      row({
        id: 's-2', workspaceId: null, bindingEnvironment: null,
        workspace: null,
      }),
      row({
        id: 's-3',
        workspace: { id: 'ws-1', status: 'archived', roots: [] },
      }),
    ]);
    const rows = await service.getSessions('user-1', 'work', {
      includeArchived: true,
    });
    expect(prisma.session.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          status: { in: ['active', 'archived'] }, kind: 'main',
        }),
      }),
    );
    expect(rows.map((r) => r.workspacePath))
      .toEqual(['/work/project', null, null]);
  });

  it('search matches title and body, includes archived, excludes side chats', async () => {
    const { service, prisma } = createService();
    prisma.session.findMany.mockResolvedValue([
      row({
        status: 'archived',
        messages: [{ content: 'the needle is here' }],
      }),
      row({ id: 's-2', title: 'Needle title', messages: [] }),
    ]);
    const { hits, truncated } = await service.searchSessions('user-1', 'needle', 'work');
    expect(truncated).toBe(false);
    expect(prisma.session.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          kind: 'main',
          status: { in: ['active', 'archived'] },
          OR: [
            { title: { contains: 'needle', mode: 'insensitive' } },
            {
              messages: {
                some: {
                  content: { contains: 'needle', mode: 'insensitive' },
                },
              },
            },
          ],
        }),
      }),
    );
    expect(hits[0]).toMatchObject({
      status: 'archived', matchIn: 'body',
      workspacePath: '/work/project',
    });
    expect(hits[0].snippet).toContain('needle');
    expect(hits[1].matchIn).toBe('title');
    await expect(service.searchSessions('user-1', '  ', 'work'))
      .rejects.toThrow('Invalid search query');
  });

  it('search truncation is marked incomplete', async () => {
    const { service, prisma } = createService();
    prisma.session.findMany.mockResolvedValue(
      Array.from({ length: 51 }, (_, index) => row({
        id: `s-${index}`,
        messages: [{ content: 'the needle is here' }],
      })),
    );
    const result = await service.searchSessions('user-1', 'needle', 'work');
    expect(result.hits).toHaveLength(50);
    expect(result.truncated).toBe(true);
    expect(prisma.session.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ take: 51 }),
    );
  });

  it('exports one session as Markdown in message order', async () => {
    const { service, prisma } = createService();
    prisma.session.findUnique.mockResolvedValue({
      userId: 'user-1', spaceId: 'work',
      id: 's-1', title: 'Alpha',
      createdAt: new Date('2026-12-31T09:00:00Z'),
      updatedAt: new Date('2026-12-31T10:00:00Z'),
    });
    prisma.message.findMany.mockResolvedValue([
      { role: 'user', content: 'question' },
      { role: 'assistant', content: 'answer' },
    ]);
    const exported = await service.exportSession('s-1', 'user-1');
    expect(exported.filename).toMatch(/\.md$/);
    expect(exported.markdown).toContain('# Alpha');
    expect(exported.markdown).toContain('- Session: s-1');
    expect(exported.markdown.indexOf('question'))
      .toBeLessThan(exported.markdown.indexOf('answer'));
  });

  it('archive status is validated and side chats cannot archive', async () => {
    const { service, prisma } = createService();
    await service.updateSession('session-1', 'user-1', {
      status: 'archived',
    } as never);
    expect(prisma.session.update).toHaveBeenCalledWith({
      where: { id: 'session-1' },
      data: { status: 'archived', updatedAt: expect.any(Date) },
    });
    await expect(service.updateSession('session-1', 'user-1', {
      status: 'deleted',
    } as never)).rejects.toThrow();
    prisma.session.findUnique.mockResolvedValue({
      userId: 'user-1', spaceId: 'work', kind: 'side-chat',
    });
    await expect(service.updateSession('side-1', 'user-1', {
      status: 'archived',
    } as never)).rejects.toThrow();
  });
});
