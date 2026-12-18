import { ForbiddenException, HttpException } from '@nestjs/common';
import {
  WorkspaceBindingService,
  deriveConversationScene,
  normalizeWorkspaceBinding,
  summarizeWorkspaceBinding,
} from './workspace-binding.service';

const boundAt = new Date('2026-12-18T07:00:00.000Z');

function unboundSession(overrides: Record<string, unknown> = {}) {
  return {
    id: 'session-1',
    spaceId: 'work',
    status: 'active',
    workspaceId: null,
    bindingRepositoryId: null,
    bindingEnvironment: null,
    bindingBranch: null,
    boundAt: null,
    ...overrides,
  };
}

function createService() {
  const prisma = {
    session: {
      findFirst: jest.fn().mockResolvedValue(unboundSession()),
      update: jest.fn().mockResolvedValue({}),
    },
    workspace: {
      findFirst: jest
        .fn()
        .mockResolvedValue({ id: 'ws-1', name: 'Ocean Workspace' }),
    },
    codeRepository: {
      findUnique: jest.fn().mockResolvedValue({
        id: 'repo-1',
        name: 'ocean',
        defaultBranch: 'main',
        spaceId: 'code',
      }),
    },
    auditLog: {
      create: jest.fn().mockResolvedValue({ id: 'audit-1' }),
      findFirst: jest.fn().mockResolvedValue(null),
    },
  };
  const spaceService = {
    assertAccess: jest.fn().mockResolvedValue(undefined),
    requireAccessibleSpace: jest
      .fn()
      .mockResolvedValue({ id: 'code', type: 'code' }),
  };
  const service = new WorkspaceBindingService(
    Object.assign(prisma, {
      $transaction: async (apply: (tx: typeof prisma) => Promise<unknown>) =>
        apply(prisma),
    }) as never,
    spaceService as never,
  );
  return { service, prisma, spaceService };
}

async function expectBindingError(
  promise: Promise<unknown>,
  status: number,
  code: string,
) {
  const error = await promise.catch((e: unknown) => e);
  expect(error).toBeInstanceOf(HttpException);
  expect((error as HttpException).getStatus()).toBe(status);
  expect((error as HttpException).getResponse()).toEqual(
    expect.objectContaining({ code }),
  );
}

describe('WorkspaceBindingService.bind (2.1)', () => {
  it('binding cloud 成功且审计落一条 bind', async () => {
    const { service, prisma, spaceService } = createService();

    const result = await service.bind('user-1', 'session-1', {
      environment: 'cloud',
      repositoryId: 'repo-1',
    });

    expect(result.scene).toBe('code');
    expect(result.binding).toEqual(
      expect.objectContaining({
        environment: 'cloud',
        repositoryId: 'repo-1',
        label: 'ocean',
        branch: 'main', // 缺省取 CodeRepository.defaultBranch
        branchVerified: true,
      }),
    );
    expect(spaceService.requireAccessibleSpace).toHaveBeenCalledWith(
      'user-1',
      'code',
    );
    expect(prisma.session.update).toHaveBeenCalledWith({
      where: { id: 'session-1' },
      data: expect.objectContaining({
        workspaceId: null,
        bindingRepositoryId: 'repo-1',
        bindingEnvironment: 'cloud',
        bindingBranch: 'main',
        boundAt: expect.any(Date),
      }),
    });
    expect(prisma.auditLog.create).toHaveBeenCalledTimes(1);
    expect(prisma.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        actorUserId: 'user-1',
        action: 'conversation.workspace_binding',
        spaceId: 'work', // 审计 spaceId 记 session.spaceId
        sessionId: 'session-1', // 填 AuditLog.sessionId 列
        inputJson: {
          kind: 'bind',
          environment: 'cloud',
          repositoryId: 'repo-1',
          branch: 'main',
          sessionId: 'session-1',
        },
      }),
    });
  });

  it('binding local 成功，branch 缺省 main 且 branchVerified false', async () => {
    const { service, prisma } = createService();

    const result = await service.bind('user-1', 'session-1', {
      environment: 'local',
      workspaceId: 'ws-1',
    });

    expect(result.binding).toEqual(
      expect.objectContaining({
        environment: 'local',
        workspaceId: 'ws-1',
        label: 'Ocean Workspace',
        branch: 'main',
        branchVerified: false,
      }),
    );
    expect(prisma.workspace.findFirst).toHaveBeenCalledWith({
      where: { id: 'ws-1', userId: 'user-1', status: 'active' },
      select: { id: true, name: true },
    });
    expect(prisma.session.update).toHaveBeenCalledWith({
      where: { id: 'session-1' },
      data: expect.objectContaining({
        workspaceId: 'ws-1',
        bindingRepositoryId: null,
        bindingEnvironment: 'local',
      }),
    });
  });

  it('binding local 存 host 上报的 branchVerified 并可读回', async () => {
    const { service, prisma } = createService();

    const result = await service.bind('user-1', 'session-1', {
      environment: 'local',
      workspaceId: 'ws-1',
      branch: 'feat/x',
      branchVerified: true,
    });

    expect(result.binding).toEqual(
      expect.objectContaining({ branch: 'feat/x', branchVerified: true }),
    );
    expect(prisma.session.update).toHaveBeenCalledWith({
      where: { id: 'session-1' },
      data: expect.objectContaining({
        bindingBranch: 'feat/x',
        bindingBranchVerified: true,
      }),
    });
    expect(
      normalizeWorkspaceBinding({
        workspaceId: 'ws-1',
        bindingRepositoryId: null,
        bindingEnvironment: 'local',
        bindingBranch: 'feat/x',
        bindingBranchVerified: true,
        boundAt,
        workspace: { id: 'ws-1', name: 'Ocean Workspace', status: 'active' },
      }),
    ).toEqual(expect.objectContaining({ branchVerified: true }));
    // 未上报核实结果的存量行仍读为未核实。
    expect(
      normalizeWorkspaceBinding({
        workspaceId: 'ws-1',
        bindingRepositoryId: null,
        bindingEnvironment: 'local',
        bindingBranch: 'feat/x',
        boundAt,
        workspace: { id: 'ws-1', name: 'Ocean Workspace', status: 'active' },
      }),
    ).toEqual(expect.objectContaining({ branchVerified: false }));
  });

  it('binding local 无 branch 时核实声明不成立', async () => {
    const { service, prisma } = createService();

    const result = await service.bind('user-1', 'session-1', {
      environment: 'local',
      workspaceId: 'ws-1',
      branchVerified: true,
    });

    expect(result.binding).toEqual(
      expect.objectContaining({ branch: 'main', branchVerified: false }),
    );
    expect(prisma.session.update).toHaveBeenCalledWith({
      where: { id: 'session-1' },
      data: expect.objectContaining({ bindingBranchVerified: false }),
    });
  });

  it('换仓审计 rebind 且旧目标清除', async () => {
    const { service, prisma } = createService();
    prisma.session.findFirst.mockResolvedValue(
      unboundSession({
        bindingEnvironment: 'cloud',
        bindingRepositoryId: 'repo-old',
        bindingBranch: 'develop',
        boundAt,
      }),
    );

    await service.bind('user-1', 'session-1', {
      environment: 'local',
      workspaceId: 'ws-1',
      branch: 'feat/x',
    });

    expect(prisma.session.update).toHaveBeenCalledWith({
      where: { id: 'session-1' },
      data: expect.objectContaining({
        workspaceId: 'ws-1',
        bindingRepositoryId: null, // 旧 cloud 目标清除
        bindingEnvironment: 'local',
        bindingBranch: 'feat/x',
      }),
    });
    expect(prisma.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        inputJson: expect.objectContaining({
          kind: 'rebind',
          environment: 'local',
          workspaceId: 'ws-1',
          branch: 'feat/x',
        }),
      }),
    });
  });

  it('environment 与目标不匹配 400 INVALID_BINDING', async () => {
    const { service, prisma } = createService();
    for (const body of [
      { environment: 'cloud', workspaceId: 'ws-1' },
      { environment: 'local', repositoryId: 'repo-1' },
      { environment: 'cloud' },
      { environment: 'local', workspaceId: 'ws-1', branch: '-evil' },
      { environment: 'cloud', repositoryId: 'repo-1', branch: 'a..b' },
      { environment: 'cloud', repositoryId: 'repo-1', extra: true },
      null,
      'cloud',
    ]) {
      await expectBindingError(
        service.bind('user-1', 'session-1', body),
        400,
        'INVALID_BINDING',
      );
    }
    expect(prisma.session.update).not.toHaveBeenCalled();
    expect(prisma.auditLog.create).not.toHaveBeenCalled();
  });

  it('非本人 workspace 404 WORKSPACE_NOT_FOUND（不泄露存在性）', async () => {
    const { service, prisma } = createService();
    prisma.workspace.findFirst.mockResolvedValue(null);

    await expectBindingError(
      service.bind('user-1', 'session-1', {
        environment: 'local',
        workspaceId: 'ws-other-user',
      }),
      404,
      'WORKSPACE_NOT_FOUND',
    );
    expect(prisma.session.update).not.toHaveBeenCalled();
  });

  it('archived 会话 409 SESSION_ARCHIVED', async () => {
    const { service, prisma } = createService();
    prisma.session.findFirst.mockResolvedValue(
      unboundSession({ status: 'archived' }),
    );

    await expectBindingError(
      service.bind('user-1', 'session-1', {
        environment: 'cloud',
        repositoryId: 'repo-1',
      }),
      409,
      'SESSION_ARCHIVED',
    );
    expect(prisma.session.update).not.toHaveBeenCalled();
  });

  it('会话不存在/非本人 404 SESSION_NOT_FOUND', async () => {
    const { service, prisma } = createService();
    prisma.session.findFirst.mockResolvedValue(null);

    await expectBindingError(
      service.bind('user-1', 'session-x', {
        environment: 'cloud',
        repositoryId: 'repo-1',
      }),
      404,
      'SESSION_NOT_FOUND',
    );
    await expectBindingError(
      service.unbind('user-1', 'session-x'),
      404,
      'SESSION_NOT_FOUND',
    );
  });

  it('仓库不存在 404 REPOSITORY_NOT_FOUND', async () => {
    const { service, prisma } = createService();
    prisma.codeRepository.findUnique.mockResolvedValue(null);

    await expectBindingError(
      service.bind('user-1', 'session-1', {
        environment: 'cloud',
        repositoryId: 'repo-x',
      }),
      404,
      'REPOSITORY_NOT_FOUND',
    );
  });

  it('cloud 跨 space 无成员资格 403 SPACE_ACCESS_DENIED', async () => {
    const { service, prisma, spaceService } = createService();
    spaceService.requireAccessibleSpace.mockRejectedValue(
      new ForbiddenException('no access'),
    );

    await expectBindingError(
      service.bind('user-1', 'session-1', {
        environment: 'cloud',
        repositoryId: 'repo-1',
      }),
      403,
      'SPACE_ACCESS_DENIED',
    );
    expect(spaceService.requireAccessibleSpace).toHaveBeenCalledWith(
      'user-1',
      'code',
    );
    expect(prisma.session.update).not.toHaveBeenCalled();
    expect(prisma.auditLog.create).not.toHaveBeenCalled();
  });

  it('local 绑定沿用 Work-only：非 Work 会话 400 INVALID_BINDING', async () => {
    const { service, prisma } = createService();
    prisma.session.findFirst.mockResolvedValue(
      unboundSession({ spaceId: 'life-user-1' }),
    );

    await expectBindingError(
      service.bind('user-1', 'session-1', {
        environment: 'local',
        workspaceId: 'ws-1',
      }),
      400,
      'INVALID_BINDING',
    );
    expect(prisma.workspace.findFirst).not.toHaveBeenCalled();
  });

  it('cloud 绑定可挂在 Work 会话上（跨 space 只看成员资格）', async () => {
    const { service } = createService();
    const result = await service.bind('user-1', 'session-1', {
      environment: 'cloud',
      repositoryId: 'repo-1',
      branch: 'feat/y',
    });
    expect(result.binding).toEqual(
      expect.objectContaining({ branch: 'feat/y', branchVerified: false }),
    );
  });
});

describe('WorkspaceBindingService.unbind (2.1)', () => {
  it('解绑清除四字段并审计 unbind，scene 按审计派生', async () => {
    const { service, prisma } = createService();
    prisma.session.findFirst.mockResolvedValue(
      unboundSession({
        bindingEnvironment: 'cloud',
        bindingRepositoryId: 'repo-1',
        bindingBranch: 'main',
        boundAt,
      }),
    );
    prisma.auditLog.findFirst.mockResolvedValue({
      inputJson: { kind: 'escalate' },
    });

    const result = await service.unbind('user-1', 'session-1');

    expect(result).toEqual({ binding: null, scene: 'work' });
    expect(prisma.session.update).toHaveBeenCalledWith({
      where: { id: 'session-1' },
      data: {
        workspaceId: null,
        bindingRepositoryId: null,
        bindingEnvironment: null,
        bindingBranch: null,
        bindingBranchVerified: false,
        boundAt: null,
      },
    });
    expect(prisma.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: 'conversation.workspace_binding',
        sessionId: 'session-1',
        inputJson: {
          kind: 'unbind',
          environment: 'cloud',
          repositoryId: 'repo-1',
          branch: 'main',
          sessionId: 'session-1',
        },
      }),
    });
  });

  it('解绑幂等：未绑定也成功且不写审计', async () => {
    const { service, prisma } = createService();

    const result = await service.unbind('user-1', 'session-1');

    expect(result).toEqual({ binding: null, scene: 'chat' });
    expect(prisma.session.update).not.toHaveBeenCalled();
    expect(prisma.auditLog.create).not.toHaveBeenCalled();
  });

  it('stale 绑定可解绑清除残留 environment', async () => {
    const { service, prisma } = createService();
    prisma.session.findFirst.mockResolvedValue(
      unboundSession({
        bindingEnvironment: 'local',
        workspaceId: null, // Workspace 已删，FK SetNull
        bindingBranch: 'main',
        boundAt,
      }),
    );

    await service.unbind('user-1', 'session-1');

    expect(prisma.session.update).toHaveBeenCalledWith({
      where: { id: 'session-1' },
      data: expect.objectContaining({ bindingEnvironment: null }),
    });
    expect(prisma.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        inputJson: expect.objectContaining({
          kind: 'unbind',
          environment: 'local',
        }),
      }),
    });
  });
});

describe('normalizeWorkspaceBinding (2.1 stale 归一化)', () => {
  it('未绑定返回 null', () => {
    expect(
      normalizeWorkspaceBinding({
        workspaceId: null,
        bindingRepositoryId: null,
        bindingEnvironment: null,
        bindingBranch: null,
        boundAt: null,
      }),
    ).toBeNull();
  });

  it('仓库删除后返回 stale（工具按未绑定处理的前提）', () => {
    expect(
      normalizeWorkspaceBinding({
        workspaceId: null,
        bindingRepositoryId: null, // FK SetNull
        bindingEnvironment: 'cloud',
        bindingBranch: 'main',
        boundAt,
        bindingRepository: null,
      }),
    ).toEqual({
      environment: 'cloud',
      branch: 'main',
      boundAt: boundAt.toISOString(),
      stale: true,
    });
  });

  it('Workspace 删除/归档后 local 绑定返回 stale', () => {
    const base = {
      bindingRepositoryId: null,
      bindingEnvironment: 'local',
      bindingBranch: 'main',
      boundAt,
    };
    expect(
      normalizeWorkspaceBinding({
        ...base,
        workspaceId: null,
        workspace: null,
      }),
    ).toEqual(expect.objectContaining({ stale: true }));
    expect(
      normalizeWorkspaceBinding({
        ...base,
        workspaceId: 'ws-1',
        workspace: { id: 'ws-1', name: 'Old', status: 'archived' },
      }),
    ).toEqual(expect.objectContaining({ stale: true }));
  });

  it('完整绑定带 label；列表精简版 {environment,label,branch}', () => {
    const row = {
      workspaceId: null,
      bindingRepositoryId: 'repo-1',
      bindingEnvironment: 'cloud',
      bindingBranch: 'feat/x',
      boundAt,
      bindingRepository: {
        id: 'repo-1',
        name: 'ocean',
        defaultBranch: 'main',
      },
    };
    expect(normalizeWorkspaceBinding(row)).toEqual({
      environment: 'cloud',
      repositoryId: 'repo-1',
      label: 'ocean',
      branch: 'feat/x',
      boundAt: boundAt.toISOString(),
      branchVerified: false,
    });
    expect(summarizeWorkspaceBinding(row)).toEqual({
      environment: 'cloud',
      label: 'ocean',
      branch: 'feat/x',
    });
    expect(
      summarizeWorkspaceBinding({
        ...row,
        bindingRepositoryId: null,
        bindingRepository: null,
      }),
    ).toEqual({
      environment: 'cloud',
      label: null,
      branch: 'feat/x',
      stale: true,
    });
  });
});

describe('deriveConversationScene (2.1 刷新恢复)', () => {
  function scenePrisma(kind: string | null) {
    return {
      auditLog: {
        findFirst: jest
          .fn()
          .mockResolvedValue(kind ? { inputJson: { kind } } : null),
      },
    };
  }

  it('GET scene 由最近 escalation 派生：escalate 后 work', async () => {
    const prisma = scenePrisma('escalate');
    await expect(
      deriveConversationScene(prisma as never, 'session-1'),
    ).resolves.toBe('work');
    expect(prisma.auditLog.findFirst).toHaveBeenCalledWith({
      where: { sessionId: 'session-1', action: 'conversation.escalation' },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { inputJson: true },
    });
  });

  it('pullback 后 chat', async () => {
    await expect(
      deriveConversationScene(scenePrisma('pullback') as never, 'session-1'),
    ).resolves.toBe('chat');
  });

  it('无记录 chat', async () => {
    await expect(
      deriveConversationScene(scenePrisma(null) as never, 'session-1'),
    ).resolves.toBe('chat');
  });
});
