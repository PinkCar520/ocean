import { Injectable, Inject, NotFoundException } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { SpaceService } from '../space/space.service';
import { createBoundWorkspaceReader } from '../tool/code-read.tools';

export interface CreateRepositoryDto {
  name: string;
  url?: string;
  path?: string;
  defaultBranch?: string;
  description?: string;
  provider?: string;
}

export interface CreateReviewDto {
  status: 'pending' | 'approved' | 'changes_requested' | 'rejected';
  comment?: string;
}

/**
 * CodeService —— Phase 6 6c：Code 投影（仓库 / Diff / Review）。
 * 数据归属 Code Space（id='code'，种子创建，所有用户经 Membership 访问）。
 * 所有查询强制 spaceId='code'；跨 Space 读写被拒（与 Space 边界一致）。
 */
@Injectable()
export class CodeService {
  static readonly CODE_SPACE_ID = 'code';

  constructor(
    @Inject('PRISMA_CLIENT') private readonly prisma: PrismaClient,
    private readonly spaceService: SpaceService,
  ) {}

  private async guard(userId: string) {
    await this.spaceService.requireAccessibleSpace(
      userId,
      CodeService.CODE_SPACE_ID,
    );
  }

  /** 仓库列表（含 Diff/Review 统计）；调用方需有 Code Space 访问权。 */
  async listRepositories(userId: string) {
    await this.guard(userId);
    const repos = await this.prisma.codeRepository.findMany({
      where: { spaceId: CodeService.CODE_SPACE_ID },
      include: {
        _count: { select: { diffs: true } },
        diffs: {
          where: { status: 'open' },
          select: {
            id: true,
            title: true,
            headRef: true,
            status: true,
            _count: { select: { reviews: true } },
          },
          orderBy: { updatedAt: 'desc' },
          take: 5,
        },
      },
      orderBy: { updatedAt: 'desc' },
    });
    return repos;
  }

  /** 创建仓库（强制归属 Code Space）。 */
  async createRepository(userId: string, data: CreateRepositoryDto) {
    await this.guard(userId);
    return this.prisma.codeRepository.create({
      data: {
        ...data,
        defaultBranch: data.defaultBranch ?? 'main',
        provider: data.provider ?? 'git',
        spaceId: CodeService.CODE_SPACE_ID,
      },
    });
  }

  /** 仓库 Diff 列表。 */
  async listDiffs(userId: string, repositoryId: string) {
    await this.guard(userId);
    const repo = await this.prisma.codeRepository.findFirst({
      where: { id: repositoryId, spaceId: CodeService.CODE_SPACE_ID },
      select: { id: true },
    });
    if (!repo)
      throw new NotFoundException(`Repository ${repositoryId} not found`);
    return this.prisma.codeDiff.findMany({
      where: { repositoryId },
      include: { reviews: { orderBy: { createdAt: 'desc' } } },
      orderBy: { updatedAt: 'desc' },
    });
  }

  /**
   * 对 Diff 提交 Review 决策（幂等：同 Diff 已审则更新）。
   * 审阅是执行后记录、不是工具权限，不触碰 run 状态。
   * 口径与 cloud 绑定一致：校验仓库所在 space 的成员资格，而非只认
   * Code Space——绑定允许任意有成员资格的 space，其 diff 须可审阅。
   */
  async decideReview(userId: string, diffId: string, dto: CreateReviewDto) {
    const diff = await this.prisma.codeDiff.findFirst({
      where: { id: diffId },
      select: { id: true, repository: { select: { spaceId: true } } },
    });
    if (!diff) throw new NotFoundException(`Diff ${diffId} not found`);
    await this.spaceService.requireAccessibleSpace(
      userId,
      diff.repository.spaceId,
    );
    const existing = await this.prisma.codeReview.findFirst({
      where: { diffId, reviewerId: userId },
      select: { id: true },
    });
    if (existing) {
      return this.prisma.codeReview.update({
        where: { id: existing.id },
        data: {
          status: dto.status,
          comment: dto.comment,
          decidedAt: new Date(),
        },
      });
    }
    return this.prisma.codeReview.create({
      data: {
        diffId,
        status: dto.status,
        reviewerId: userId,
        comment: dto.comment,
        decidedAt: new Date(),
      },
    });
  }

  /** 总览：仓库数、待审 Diff、我的待审。 */
  async overview(userId: string) {
    await this.guard(userId);
    const [repoCount, openDiffs, myPending] = await Promise.all([
      this.prisma.codeRepository.count({
        where: { spaceId: CodeService.CODE_SPACE_ID },
      }),
      this.prisma.codeDiff.count({
        where: {
          status: 'open',
          repository: { spaceId: CodeService.CODE_SPACE_ID },
        },
      }),
      this.prisma.codeDiff.count({
        where: {
          status: 'open',
          repository: { spaceId: CodeService.CODE_SPACE_ID },
          reviews: { none: { reviewerId: userId } },
        },
      }),
    ]);
    return { repoCount, openDiffs, myPending };
  }

  // ── 终端投影（记录型）──────────────────────────────────────────

  /** 终端会话列表（含命令数 + 最近命令）。 */
  async listTerminals(userId: string) {
    await this.guard(userId);
    return this.prisma.terminalSession.findMany({
      where: { spaceId: CodeService.CODE_SPACE_ID },
      include: {
        repository: { select: { id: true, name: true } },
        _count: { select: { commands: true } },
        commands: {
          orderBy: { createdAt: 'desc' },
          take: 3,
          select: { id: true, input: true, exitCode: true, createdAt: true },
        },
      },
      orderBy: { updatedAt: 'desc' },
    });
  }

  /** 创建终端会话。 */
  async createTerminal(
    userId: string,
    data: { title?: string; cwd?: string; repositoryId?: string },
  ) {
    await this.guard(userId);
    // repository 需属于 Code Space
    if (data.repositoryId) {
      const repo = await this.prisma.codeRepository.findFirst({
        where: { id: data.repositoryId, spaceId: CodeService.CODE_SPACE_ID },
        select: { id: true },
      });
      if (!repo)
        throw new NotFoundException(
          `Repository ${data.repositoryId} not found`,
        );
    }
    return this.prisma.terminalSession.create({
      data: {
        title: data.title ?? '终端',
        cwd: data.cwd,
        repositoryId: data.repositoryId ?? null,
        spaceId: CodeService.CODE_SPACE_ID,
      },
    });
  }

  /** 记录一条命令（真实执行留给 CLI/Desktop；此处持久化历史与产物）。 */
  async recordCommand(
    userId: string,
    sessionId: string,
    data: {
      input: string;
      output?: string;
      exitCode?: number;
      durationMs?: number;
    },
  ) {
    await this.guard(userId);
    const session = await this.prisma.terminalSession.findFirst({
      where: { id: sessionId, spaceId: CodeService.CODE_SPACE_ID },
      select: { id: true, status: true },
    });
    if (!session)
      throw new NotFoundException(`Terminal ${sessionId} not found`);
    const command = await this.prisma.terminalCommand.create({
      data: {
        sessionId,
        input: data.input,
        output: data.output,
        exitCode: data.exitCode,
        durationMs: data.durationMs,
        spaceId: CodeService.CODE_SPACE_ID,
      },
    });
    // 关闭的会话被再次执行时自动重开
    if (session.status !== 'open') {
      await this.prisma.terminalSession.update({
        where: { id: sessionId },
        data: { status: 'open' },
      });
    }
    return command;
  }

  /**
   * 会话绑定云端仓库只读文件树/预览（A7 Web 右栏）。绑定解析、成员
   * 复查与路径安全与 code.read 工具同一实现；不走 Code Space guard，
   * 仓库可属任意 space，reader 按仓库 space 复查成员资格。
   */
  async listBoundFiles(userId: string, sessionId: string, path: string) {
    return createBoundWorkspaceReader(this.prisma).listBoundFiles(
      userId, sessionId, path,
    );
  }

  async readBoundFile(userId: string, sessionId: string, path: string) {
    return createBoundWorkspaceReader(this.prisma).readBoundFile(
      userId, sessionId, path,
    );
  }

  /**
   * 草稿选仓只读文件树/预览：会话尚未创建时按仓库 id + 所选分支
   * 读，与会话绑定面同一 reader（成员复查、路径与分支校验一致）。
   */
  async listDraftRepositoryFiles(
    userId: string, repositoryId: string,
    branch: string | undefined, path: string,
  ) {
    return createBoundWorkspaceReader(this.prisma)
      .listDraftRepositoryFiles(userId, repositoryId, branch, path);
  }

  async listBoundChanges(
    userId: string, sessionId: string,
    scope: 'working-tree' | 'branch',
  ) {
    return createBoundWorkspaceReader(this.prisma).listBoundChanges(
      userId, sessionId, scope,
    );
  }

  async listDraftRepositoryChanges(
    userId: string, repositoryId: string,
    branch: string | undefined, scope: 'working-tree' | 'branch',
  ) {
    return createBoundWorkspaceReader(this.prisma)
      .listDraftRepositoryChanges(userId, repositoryId, branch, scope);
  }

  async revertBoundChange(userId: string, sessionId: string) {
    return createBoundWorkspaceReader(this.prisma).revertBoundChange(
      userId, sessionId,
    );
  }

  async searchBoundFiles(
    userId: string, sessionId: string,
    request: { query: string; respectIgnore: boolean; showDotFiles: boolean },
    signal?: AbortSignal,
  ) {
    return createBoundWorkspaceReader(this.prisma).searchBoundFiles(
      userId, sessionId, request, signal,
    );
  }

  async searchDraftRepositoryFiles(
    userId: string, repositoryId: string,
    branch: string | undefined,
    request: { query: string; respectIgnore: boolean; showDotFiles: boolean },
    signal?: AbortSignal,
  ) {
    return createBoundWorkspaceReader(this.prisma)
      .searchDraftRepositoryFiles(
        userId, repositoryId, branch, request, signal);
  }

  async readDraftRepositoryFile(
    userId: string, repositoryId: string,
    branch: string | undefined, path: string,
  ) {
    return createBoundWorkspaceReader(this.prisma)
      .readDraftRepositoryFile(userId, repositoryId, branch, path);
  }

  /** 终端详情（含完整命令历史）。 */
  async getTerminal(userId: string, sessionId: string) {
    await this.guard(userId);
    const session = await this.prisma.terminalSession.findFirst({
      where: { id: sessionId, spaceId: CodeService.CODE_SPACE_ID },
      include: {
        repository: { select: { id: true, name: true } },
        commands: { orderBy: { createdAt: 'asc' } },
      },
    });
    if (!session)
      throw new NotFoundException(`Terminal ${sessionId} not found`);
    return session;
  }
}
