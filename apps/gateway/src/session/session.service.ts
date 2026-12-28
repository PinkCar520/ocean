import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  ForbiddenException,
  Inject,
} from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { SpaceService } from '../space/space.service';
import { workspaceBindingBranchSchema } from '@ocean/contracts';
import {
  WORKSPACE_BINDING_INCLUDE,
  deriveConversationScene,
  normalizeWorkspaceBinding,
  summarizeWorkspaceBinding,
  workspaceBindingAuditData,
} from './workspace-binding.service';

/** A synced local CLI session whose sync was turned off: invisible. */
export function isHiddenCliSyncSession(session: {
  cliSessionId?: string | null;
  cliSyncEnabled?: boolean;
}): boolean {
  return Boolean(session.cliSessionId) && session.cliSyncEnabled !== true;
}

export interface CreateMessageDto {
  role: 'user' | 'assistant' | 'system';
  content: string;
  parentId?: string | null;
  parts?: any;
  attachments?: any;
  usage?: { inputTokens: number; outputTokens: number; totalTokens: number };
}

@Injectable()
export class SessionService {
  constructor(
    @Inject('PRISMA_CLIENT') private prisma: PrismaClient,
    private readonly spaceService: SpaceService,
  ) {}

  // ── Session CRUD ──────────────────────────────────────────────
  // Phase 5：会话归属 Space。所有查询强制 spaceId 范围；
  // 客户端当前无 Space 概念，默认解析到 Work Space。

  async getSessions(
    userId: string,
    spaceId = SpaceService.DEFAULT_WORK_SPACE_ID,
    options: { includeUnsyncedCli?: boolean } = {},
  ) {
    // Unified entry: 'all' lists every space the caller belongs to.
    // Membership still scopes the result; isolation semantics unchanged.
    const spaceScope =
      spaceId === 'all'
        ? {
            in: (
              await this.prisma.membership.findMany({
                where: { userId, status: 'active' },
                select: { spaceId: true },
              })
            ).map((membership) => membership.spaceId),
          }
        : spaceId;
    if (spaceId !== 'all') {
      await this.spaceService.assertAccess(userId, spaceId);
    }
    const sessions = await this.prisma.session.findMany({
      // 2.7: CLI sessions stay out of the unified list by default; only
      // a session whose per-session sync is explicitly on appears, and
      // turning sync off removes it. The CLI's own explicit Gateway
      // listing (continue/fork lookup) opts in via includeUnsyncedCli.
      where: {
        userId,
        status: 'active',
        spaceId: spaceScope,
        ...(options.includeUnsyncedCli
          ? {}
          : { NOT: { channel: 'cli', cliSyncEnabled: false } }),
      },
      select: {
        id: true,
        title: true,
        channel: true,
        status: true,
        activeSkillId: true,
        pinned: true,
        projectId: true,
        spaceId: true,
        workspaceId: true,
        bindingRepositoryId: true,
        bindingEnvironment: true,
        bindingBranch: true,
        bindingBranchVerified: true,
        boundAt: true,
        cliSessionId: true,
        cliSyncEnabled: true,
        cliSyncedAt: true,
        permissionMode: true,
        executionEnvironment: true,
        memoryEnabled: true,
        ...WORKSPACE_BINDING_INCLUDE,
        updatedAt: true,
        createdAt: true,
        _count: { select: { messages: true } },
      },
      orderBy: { updatedAt: 'desc' },
    });

    // 列表带 binding 精简版 {environment,label,branch} 供侧栏标注；
    // 不带 scene，避免 N+1 审计查询。
    return sessions.map((s) => ({
      id: s.id,
      title: s.title,
      channel: s.channel,
      status: s.status,
      activeSkillId: s.activeSkillId,
      pinned: s.pinned,
      projectId: s.projectId,
      spaceId: s.spaceId,
      workspaceId: s.workspaceId,
      bindingRepositoryId: s.bindingRepositoryId,
      binding: summarizeWorkspaceBinding(s),
      // Source + sync state for list annotation; null for non-CLI-sync rows.
      cliSync: s.cliSessionId
        ? { enabled: s.cliSyncEnabled, syncedAt: s.cliSyncedAt }
        : null,
      permissionMode: s.permissionMode,
      executionEnvironment: s.executionEnvironment,
      memoryEnabled: s.memoryEnabled,
      messageCount: s._count.messages,
      updatedAt: s.updatedAt,
      createdAt: s.createdAt,
    }));
  }

  async createSession(
    userId: string,
    channel = 'web',
    title = 'New Chat',
    activeSkillId?: string,
    spaceId = SpaceService.DEFAULT_WORK_SPACE_ID,
    workspaceId?: string,
    bindingBranch?: string,
    stamps: {
      permissionMode?: 'manual' | 'auto' | 'bypass';
      executionEnvironment?: 'local' | 'cloud';
      memoryEnabled?: boolean;
      /** Cloud draft repository picked before the first message. */
      repositoryId?: string;
    } = {},
  ) {
    if (
      stamps.permissionMode !== undefined &&
      stamps.permissionMode !== 'manual' &&
      stamps.permissionMode !== 'auto' &&
      stamps.permissionMode !== 'bypass'
    ) {
      throw new BadRequestException(
        `Invalid permission mode: ${stamps.permissionMode}`,
      );
    }
    if (
      stamps.executionEnvironment !== undefined &&
      stamps.executionEnvironment !== 'local' &&
      stamps.executionEnvironment !== 'cloud'
    ) {
      throw new BadRequestException(
        `Invalid execution environment: ${stamps.executionEnvironment}`,
      );
    }
    await this.spaceService.requireAccessibleSpace(userId, spaceId);
    // 建会话时传 workspaceId 即 local 绑定（2.1；CLI 改传 workspaceId，
    // 不再传 workspacePath/workspaceSnapshot）。local 沿用 Work-only，
    // 目标须本人所有且 active，统一 404 不泄露存在性。
    let binding: {
      workspaceId: string | null;
      bindingRepositoryId: string | null;
      bindingEnvironment: string | null;
      bindingBranch: string | null;
      bindingBranchVerified: boolean;
      boundAt: Date | null;
    } = {
      workspaceId: null,
      bindingRepositoryId: null,
      bindingEnvironment: null,
      bindingBranch: null,
      bindingBranchVerified: false,
      boundAt: null,
    };
    let workspaceName: string | undefined;
    let repository: {
      id: string;
      name: string;
      defaultBranch: string;
    } | undefined;
    if (workspaceId !== undefined && stamps.repositoryId !== undefined) {
      throw new BadRequestException({
        code: 'INVALID_BINDING',
        message: 'A session cannot bind both a local workspace and a cloud repository',
      });
    }
    if (stamps.repositoryId !== undefined) {
      // Cloud draft picked a repository before the first message:
      // validate exactly like PUT workspace-binding, then the single
      // session insert below carries the binding columns, so creating
      // the session and binding the repository are one atomic write.
      if (stamps.executionEnvironment === 'local') {
        throw new BadRequestException({
          code: 'INVALID_BINDING',
          message: 'A cloud repository cannot be bound to a local session',
        });
      }
      const found = await this.prisma.codeRepository.findUnique({
        where: { id: stamps.repositoryId },
        select: { id: true, name: true, defaultBranch: true, spaceId: true },
      });
      if (!found) {
        throw new NotFoundException({
          code: 'REPOSITORY_NOT_FOUND',
          message: `Repository ${stamps.repositoryId} not found`,
        });
      }
      try {
        await this.spaceService.requireAccessibleSpace(userId, found.spaceId);
      } catch (error) {
        if (error instanceof ForbiddenException) {
          throw new ForbiddenException({
            code: 'SPACE_ACCESS_DENIED',
            message: `User has no access to space ${found.spaceId}`,
          });
        }
        throw error;
      }
      const branch = bindingBranch ?? found.defaultBranch;
      if (!workspaceBindingBranchSchema.safeParse(branch).success) {
        throw new BadRequestException({
          code: 'INVALID_BINDING',
          message: `Invalid branch name: ${branch}`,
        });
      }
      repository = found;
      binding = {
        workspaceId: null,
        bindingRepositoryId: found.id,
        bindingEnvironment: 'cloud',
        bindingBranch: branch,
        bindingBranchVerified: branch === found.defaultBranch,
        boundAt: new Date(),
      };
    }
    if (workspaceId !== undefined) {
      if (spaceId !== SpaceService.DEFAULT_WORK_SPACE_ID) {
        throw new BadRequestException(
          'A local workspace can only be attached to a Work session',
        );
      }
      if (
        bindingBranch !== undefined &&
        !workspaceBindingBranchSchema.safeParse(bindingBranch).success
      ) {
        throw new BadRequestException({
          code: 'INVALID_BINDING',
          message: `Invalid branch name: ${bindingBranch}`,
        });
      }
      const workspace = await this.prisma.workspace.findFirst({
        where: { id: workspaceId, userId, status: 'active' },
        select: { id: true, name: true },
      });
      if (!workspace) {
        throw new NotFoundException({
          code: 'WORKSPACE_NOT_FOUND',
          message: `Workspace ${workspaceId} not found`,
        });
      }
      workspaceName = workspace.name;
      binding = {
        workspaceId: workspace.id,
        bindingRepositoryId: null,
        bindingEnvironment: 'local',
        bindingBranch: bindingBranch ?? 'main',
        // 建会话路径无 host 核实上报，恒未核实；核实走绑定更新。
        bindingBranchVerified: false,
        boundAt: new Date(),
      };
    }
    const createData = {
      userId,
      channel,
      title,
      status: 'active',
      activeSkillId,
      spaceId,
      permissionMode: stamps.permissionMode ?? null,
      executionEnvironment: stamps.executionEnvironment ?? null,
      memoryEnabled: stamps.memoryEnabled ?? null,
      ...binding,
    };
    // A repository bound at creation is audited like a PUT bind, in
    // the same transaction as the session insert: no session row can
    // exist half-bound, and a failed bind leaves no orphan session.
    const created = repository
      ? await this.prisma.$transaction(async (tx) => {
          const session = await tx.session.create({ data: createData });
          await tx.auditLog.create({
            data: workspaceBindingAuditData(userId, spaceId, session.id, {
              kind: 'bind',
              environment: 'cloud',
              repositoryId: repository.id,
              branch: binding.bindingBranch,
            }),
          });
          return session;
        })
      : await this.prisma.session.create({ data: createData });
    return {
      ...created,
      binding: normalizeWorkspaceBinding({
        ...binding,
        workspace: workspaceName
          ? {
              id: binding.workspaceId as string,
              name: workspaceName,
              status: 'active',
            }
          : null,
        bindingRepository: repository ?? null,
      }),
    };
  }

  async getSessionById(id: string, userId: string, spaceId?: string) {
    const session = await this.prisma.session.findFirst({
      where: { id, userId, ...(spaceId ? { spaceId } : {}) },
      include: WORKSPACE_BINDING_INCLUDE,
    });
    if (!session || isHiddenCliSyncSession(session)) {
      throw new NotFoundException(`Session ${id} not found`);
    }
    await this.spaceService.assertAccess(userId, session.spaceId);
    const { workspace, bindingRepository, ...rest } = session;
    // 刷新恢复：binding 归一化（含 stale）+ scene 由最近 escalation
    // 审计派生（绑定≠已升级，有 binding 且无 escalate 时 scene 仍 chat）。
    return {
      ...rest,
      binding: normalizeWorkspaceBinding({
        ...rest,
        workspace,
        bindingRepository,
      }),
      scene: await deriveConversationScene(this.prisma, id),
    };
  }

  async forkSession(id: string, userId: string, messageId?: string) {
    const source = await this.getSessionById(id, userId);
    await this.spaceService.requireAccessibleSpace(userId, source.spaceId);
    return this.prisma.$transaction(async (tx) => {
      const rows = await tx.message.findMany({
        where: { sessionId: id },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      });
      const byId = new Map(rows.map((row) => [row.id, row]));
      const branch: typeof rows = [];
      const visited = new Set<string>();
      let message = messageId === undefined ? rows.at(-1) : byId.get(messageId);
      if (messageId !== undefined && !message)
        throw new NotFoundException('Fork message not found in this session.');
      while (message) {
        if (visited.has(message.id))
          throw new ConflictException('Session history contains a cycle.');
        visited.add(message.id);
        branch.push(message);
        const parentId: string | null = message.parentId;
        const parent = parentId === null ? undefined : byId.get(parentId);
        if (parentId !== null && !parent) {
          throw new ConflictException(
            'Session history contains a missing parent.',
          );
        }
        message = parent;
      }

      // Fork 继承绑定（复制 workspaceId + 绑定字段，含 stale 残留态），
      // 审计记 bind 且 via:'fork'。不重新校验目标成员资格/存在性：
      // 目标已删时 FK 已 SetNull，归一化自然呈 stale。
      // 同步源 fork（#1）：副本是可继续的普通 Web 会话——channel='web'、
      // 标题加 ' (Fork)'、显式清 cli 三字段，免得再被当成只读镜像或被
      // 下一次同步覆盖。非同步源标题/channel 不变。
      const syncedSource = Boolean(
        source.cliSessionId && source.cliSyncEnabled,
      );
      const fork = await tx.session.create({
        data: {
          userId,
          spaceId: source.spaceId,
          title: syncedSource ? `${source.title} (Fork)` : source.title,
          channel: syncedSource ? 'web' : source.channel,
          cliSessionId: null,
          cliSyncEnabled: false,
          cliSyncedAt: null,
          // 权限档随会话走（#2）；本地标记不继承（#3）：fork 在云端继续。
          permissionMode: source.permissionMode ?? null,
          executionEnvironment: null,
          memoryEnabled: source.memoryEnabled ?? null,
          workspaceId: source.workspaceId,
          bindingRepositoryId: source.bindingRepositoryId,
          bindingEnvironment: source.bindingEnvironment,
          bindingBranch: source.bindingBranch,
          bindingBranchVerified: source.bindingBranchVerified,
          boundAt: source.boundAt,
        },
      });
      if (
        source.bindingEnvironment === 'local' ||
        source.bindingEnvironment === 'cloud'
      ) {
        await tx.auditLog.create({
          data: workspaceBindingAuditData(userId, source.spaceId, fork.id, {
            kind: 'bind',
            environment: source.bindingEnvironment,
            workspaceId: source.workspaceId ?? undefined,
            repositoryId: source.bindingRepositoryId ?? undefined,
            branch: source.bindingBranch,
            via: 'fork',
          }),
        });
      }
      let parentId: string | null = null;
      const messages = branch.reverse().map((row) => {
        const id = randomUUID();
        const data = {
          id,
          parentId,
          sessionId: fork.id,
          role: row.role,
          content: row.content,
          parts: row.parts === null ? Prisma.DbNull : row.parts,
          attachments:
            row.attachments === null ? Prisma.DbNull : row.attachments,
          usage: row.usage === null ? Prisma.DbNull : row.usage,
          createdAt: row.createdAt,
        };
        parentId = id;
        return data;
      });
      if (messages.length) await tx.message.createMany({ data: messages });
      return { ...fork, binding: source.binding };
    });
  }

  async getProjectChoices(id: string, userId: string) {
    const session = await this.assertOwnership(id, userId);
    return this.prisma.knowledgeProject.findMany({
      where: { spaceId: session.spaceId, OR: [{ isPublic: true }, { userId }] },
      select: { id: true, name: true },
      orderBy: { name: 'asc' },
    });
  }

  async updateSession(
    id: string,
    userId: string,
    data: { title?: string; status?: string; activeSkillId?: string; pinned?: boolean; projectId?: string | null; permissionMode?: 'manual' | 'auto' | 'bypass'; memoryEnabled?: boolean | null },
  ) {
    const session = await this.assertOwnership(id, userId);
    if (data.projectId) {
      const project = await this.prisma.knowledgeProject.findFirst({
        where: {
          id: data.projectId,
          spaceId: session.spaceId,
          OR: [{ isPublic: true }, { userId }],
        },
        select: { id: true },
      });
      if (!project) throw new NotFoundException('Project is unavailable in this session space');
    }
    return this.prisma.session.update({
      where: { id },
      data: { ...data, updatedAt: new Date() },
    });
  }

  async deleteSession(id: string, userId: string) {
    await this.assertOwnership(id, userId);
    // messages 因 onDelete: Cascade 自动级联删除
    await this.prisma.session.delete({ where: { id } });
    return { success: true };
  }

  async deleteAllSessions(userId: string) {
    await this.prisma.session.deleteMany({ where: { userId } });
    return { success: true };
  }

  // ── Message CRUD ──────────────────────────────────────────────

  /**
   * 追加单条消息到会话（流式完成后由 ChatService 调用）
   * @returns 创建的消息 ID（用于关联 CapsuleSnapshot）
   */
  async addMessage(sessionId: string, dto: CreateMessageDto): Promise<string> {
    return this.prisma.$transaction(async tx => {
      let parentId = dto.parentId;
      if (parentId === undefined) {
        const lastMsg = await tx.message.findFirst({
          where: { sessionId },
          orderBy: { createdAt: 'desc' },
          select: { id: true },
        });
        parentId = lastMsg?.id;
      } else if (parentId !== null) {
        const parent = await tx.message.findFirst({
          where: { id: parentId, sessionId },
          select: { id: true },
        });
        if (!parent) throw new BadRequestException('Parent message is not in this session.');
      }

      const created = await tx.message.create({
        data: {
          sessionId,
          parentId: parentId ?? undefined,
          role: dto.role,
          content: dto.content,
          parts: dto.parts ?? undefined,
          attachments: dto.attachments ?? undefined,
          usage: dto.usage ?? undefined,
        },
      });
      await tx.session.update({
        where: { id: sessionId },
        data: { updatedAt: new Date() },
      });
      return created.id;
    });
  }

  /**
   * 获取会话的所有消息 — 刷新恢复的关键接口
   */
  async getMessages(sessionId: string, userId: string) {
    // 先鉴权：确认该会话属于当前用户
    await this.assertOwnership(sessionId, userId);

    const rows = await this.prisma.message.findMany({
      where: { sessionId },
      orderBy: { createdAt: 'asc' }, // 改为按时间升序，前端负责根据 parentId 构建树
    });

    // 转换为 Vercel AI SDK UIMessage 格式，前端 useChat 可直接消费
    return rows.map((row) => ({
      id: row.id,
      parentId: row.parentId ?? undefined,
      role: row.role as 'user' | 'assistant' | 'system',
      content: row.content,
      parts: row.parts ?? undefined,
      experimental_attachments: row.attachments ?? undefined,
      usage: row.usage ?? undefined,
      createdAt: row.createdAt,
    }));
  }

  /**
   * 删除会话内所有消息（重新生成时使用）
   */
  async clearMessages(sessionId: string, userId: string): Promise<void> {
    await this.assertOwnership(sessionId, userId);
    await this.prisma.message.deleteMany({ where: { sessionId } });
  }

  // ── Internal ──────────────────────────────────────────────────

  private async assertOwnership(sessionId: string, userId: string) {
    const session = await this.prisma.session.findUnique({
      where: { id: sessionId },
      select: {
        userId: true,
        spaceId: true,
        cliSessionId: true,
        cliSyncEnabled: true,
      },
    });
    if (!session || isHiddenCliSyncSession(session)) {
      throw new NotFoundException(`Session ${sessionId} not found`);
    }
    if (session.userId !== userId) {
      throw new ForbiddenException(
        `Session ${sessionId} does not belong to current user`,
      );
    }
    await this.spaceService.assertAccess(userId, session.spaceId);
    return session;
  }
}
