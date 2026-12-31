/**
 * workspace-binding.service.ts —— 2.1 会话 workspace 绑定（后端）。
 *
 * 绑定是会话属性，落在 Session 上（不新建绑定表）：
 * - local：workspaceId → Workspace，仅 Work space 会话（沿用既有口径），
 *   目标须本人所有且 active，否则统一 404 不泄露存在性。
 * - cloud：bindingRepositoryId → CodeRepository，校验 repository 所在
 *   space 的成员资格（复用 CodeService.guard 口径：
 *   SpaceService.requireAccessibleSpace），跨 space 无成员资格拒绝。
 * 不变量：environment='local' ⇔ workspaceId 非空且 bindingRepositoryId 空；
 * 'cloud' ⇔ 反之；null ⇔ 两者皆空且 branch/boundAt 空（本 service 强制）。
 * 目标被删 FK SetNull 后 environment 残留，读取归一化为 stale
 * （只读不回写），工具加载按未绑定处理（2.2）。
 * 审计：conversation.workspace_binding，元数据-only，填 AuditLog.sessionId
 * 列，spaceId 记 session.spaceId。
 */
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { PrismaClient } from '@prisma/client';
import {
  workspaceBindingBranchSchema,
  workspaceBindingRequestSchema,
  type WorkspaceBinding,
} from '@ocean/contracts';
import { SpaceService } from '../space/space.service';
import { ESCALATION_ACTION } from '../audit/audit.service';

export const WORKSPACE_BINDING_ACTION = 'conversation.workspace_binding';

export type ConversationScene = 'chat' | 'work';

/** 归一化所需的 Session 绑定字段 + 目标关系（label/stale 判定）。 */
export interface BindingSessionRow {
  workspaceId: string | null;
  bindingRepositoryId: string | null;
  bindingEnvironment: string | null;
  bindingBranch: string | null;
  bindingBranchVerified?: boolean | null;
  boundAt: Date | null;
  workspace?: {
    id: string;
    name: string;
    status?: string;
    roots?: unknown;
  } | null;
  bindingRepository?: {
    id: string;
    name: string;
    defaultBranch?: string;
  } | null;
  createdAt?: Date;
  updatedAt?: Date;
}

/** 列表精简版绑定（侧栏标注）。 */
export interface WorkspaceBindingSummary {
  environment: 'local' | 'cloud';
  label: string | null;
  branch: string;
  stale?: true;
}

/** Prisma include：绑定目标关系（GET/list 共用，避免 N+1）。 */
export const WORKSPACE_BINDING_INCLUDE = {
  workspace: { select: { id: true, name: true, status: true, roots: true } },
  bindingRepository: {
    select: { id: true, name: true, defaultBranch: true },
  },
} as const;

function bindingError(
  Exception: new (response: object) => HttpException,
  code: string,
  message: string,
): HttpException {
  return new Exception({ code, message });
}

function invalidBinding(message: string): HttpException {
  return bindingError(BadRequestException, 'INVALID_BINDING', message);
}

/**
 * 读取归一化：未绑定 → null；目标 FK/关系已消失（或 Workspace 已归档）
 * → stale 视图；否则完整绑定。只读，不回写。
 */
export function normalizeWorkspaceBinding(
  session: BindingSessionRow,
): WorkspaceBinding | null {
  const environment = session.bindingEnvironment;
  if (environment !== 'local' && environment !== 'cloud') return null;
  const branch = session.bindingBranch ?? 'main';
  const boundAt = (
    session.boundAt ??
    session.updatedAt ??
    session.createdAt ??
    new Date(0)
  ).toISOString();

  if (environment === 'local') {
    const workspace = session.workspace;
    if (
      !session.workspaceId ||
      !workspace ||
      (workspace.status !== undefined && workspace.status !== 'active')
    ) {
      return {
        environment,
        branch,
        boundAt,
        branchVerified: false,
        stale: true,
      };
    }
    return {
      environment,
      workspaceId: session.workspaceId,
      label: workspace.name,
      branch,
      boundAt,
      // host 上报的核实结果存列读取；未上报（缺省）即未核实。
      branchVerified: session.bindingBranchVerified === true,
    };
  }

  const repository = session.bindingRepository;
  if (!session.bindingRepositoryId || !repository) {
    return { environment, branch, boundAt, stale: true };
  }
  return {
    environment,
    repositoryId: session.bindingRepositoryId,
    label: repository.name,
    branch,
    boundAt,
    branchVerified:
      repository.defaultBranch !== undefined &&
      branch === repository.defaultBranch,
  };
}

/**
 * Bound workspace primary root path for list rows (docs/architecture/session-reliability.md):
 * only a live local binding has one; unbound, cloud-bound, stale or
 * malformed roots are null so the UI never guesses a folder.
 */
export function workspacePathOf(session: BindingSessionRow): string | null {
  if (session.bindingEnvironment !== 'local' || !session.workspaceId) {
    return null;
  }
  const workspace = session.workspace;
  if (!workspace || workspace.id !== session.workspaceId
      || (workspace.status !== undefined && workspace.status !== 'active')
      || !Array.isArray(workspace.roots)) {
    return null;
  }
  const primary = workspace.roots.find(
    (root): root is { role: string; path: string } =>
      Boolean(root) && typeof root === 'object'
      && (root as { role?: unknown }).role === 'primary'
      && typeof (root as { path?: unknown }).path === 'string'
      && Boolean((root as { path: string }).path.trim()),
  );
  return primary?.path ?? null;
}

export function summarizeWorkspaceBinding(
  session: BindingSessionRow,
): WorkspaceBindingSummary | null {
  const binding = normalizeWorkspaceBinding(session);
  if (!binding) return null;
  return {
    environment: binding.environment,
    label: binding.label ?? null,
    branch: binding.branch,
    ...(binding.stale ? { stale: true as const } : {}),
  };
}

/**
 * 场景派生（刷新恢复）：最近一条 conversation.escalation 审计
 * kind='escalate' ⇒ 'work'（其后无 pullback 纠正），否则 'chat'。
 * 用 AuditLog.sessionId 列查询。
 */
export async function deriveConversationScene(
  prisma: Pick<PrismaClient, 'auditLog'>,
  sessionId: string,
): Promise<ConversationScene> {
  const latest = await prisma.auditLog.findFirst({
    where: { sessionId, action: ESCALATION_ACTION },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: { inputJson: true },
  });
  const kind = (latest?.inputJson as { kind?: unknown } | null)?.kind;
  return kind === 'escalate' ? 'work' : 'chat';
}

export interface WorkspaceBindingAuditInput {
  kind: 'bind' | 'rebind' | 'unbind';
  environment: 'local' | 'cloud';
  workspaceId?: string;
  repositoryId?: string;
  branch: string | null;
  via?: 'fork';
}

/** binding 审计行（元数据-only，不存路径全文）；fork 继承共用。 */
export function workspaceBindingAuditData(
  actorUserId: string,
  spaceId: string,
  sessionId: string,
  input: WorkspaceBindingAuditInput,
) {
  return {
    actorUserId,
    action: WORKSPACE_BINDING_ACTION,
    spaceId,
    sessionId,
    inputJson: {
      kind: input.kind,
      environment: input.environment,
      ...(input.environment === 'local' && input.workspaceId
        ? { workspaceId: input.workspaceId }
        : {}),
      ...(input.environment === 'cloud' && input.repositoryId
        ? { repositoryId: input.repositoryId }
        : {}),
      branch: input.branch,
      sessionId,
      ...(input.via ? { via: input.via } : {}),
    },
    authorization: 'user',
  };
}

@Injectable()
export class WorkspaceBindingService {
  constructor(
    @Inject('PRISMA_CLIENT') private readonly prisma: PrismaClient,
    private readonly spaceService: SpaceService,
  ) {}

  /** PUT 绑定/换仓（整体替换，幂等）。 */
  async bind(
    userId: string,
    sessionId: string,
    body: unknown,
  ): Promise<{ binding: WorkspaceBinding; scene: 'code' }> {
    const parsed = workspaceBindingRequestSchema.safeParse(body);
    if (!parsed.success) {
      throw invalidBinding(
        `Invalid workspace binding: ${parsed.error.issues[0]?.message ?? 'invalid data'}`,
      );
    }
    const request = parsed.data;
    const session = await this.requireOwnedSession(userId, sessionId);
    if (session.status === 'archived') {
      throw bindingError(
        ConflictException,
        'SESSION_ARCHIVED',
        'An archived session cannot be bound to a workspace',
      );
    }
    await this.assertSessionSpaceAccess(userId, session.spaceId);

    const boundAt = new Date();
    let branch: string;
    let label: string;
    let branchVerified: boolean;
    if (request.environment === 'local') {
      if (session.spaceId !== SpaceService.DEFAULT_WORK_SPACE_ID) {
        throw invalidBinding(
          'A local workspace can only be attached to a Work session',
        );
      }
      const workspace = await this.prisma.workspace.findFirst({
        where: { id: request.workspaceId, userId, status: 'active' },
        select: { id: true, name: true },
      });
      if (!workspace) {
        throw bindingError(
          NotFoundException,
          'WORKSPACE_NOT_FOUND',
          `Workspace ${request.workspaceId} not found`,
        );
      }
      // local 真实分支由 host 核实后随请求上报；未带 branch 的
      // 核实声明不成立（缺省 main 未经核实），按未核实存。
      branch = request.branch ?? 'main';
      label = workspace.name;
      branchVerified = request.branchVerified === true && request.branch !== undefined;
    } else {
      const repository = await this.prisma.codeRepository.findUnique({
        where: { id: request.repositoryId },
        select: { id: true, name: true, defaultBranch: true, spaceId: true },
      });
      if (!repository) {
        throw bindingError(
          NotFoundException,
          'REPOSITORY_NOT_FOUND',
          `Repository ${request.repositoryId} not found`,
        );
      }
      // CodeService.guard 口径：repository 所在 space 的成员资格。
      try {
        await this.spaceService.requireAccessibleSpace(
          userId,
          repository.spaceId,
        );
      } catch (error) {
        if (error instanceof ForbiddenException) {
          throw bindingError(
            ForbiddenException,
            'SPACE_ACCESS_DENIED',
            `User has no access to space ${repository.spaceId}`,
          );
        }
        throw error;
      }
      branch = request.branch ?? repository.defaultBranch;
      if (!workspaceBindingBranchSchema.safeParse(branch).success) {
        throw invalidBinding(`Invalid branch name: ${branch}`);
      }
      label = repository.name;
      branchVerified = branch === repository.defaultBranch;
    }

    const kind = session.bindingEnvironment ? 'rebind' : 'bind';
    await this.prisma.$transaction(async (tx) => {
      await tx.session.update({
        where: { id: sessionId },
        data: {
          workspaceId:
            request.environment === 'local' ? request.workspaceId : null,
          bindingRepositoryId:
            request.environment === 'cloud' ? request.repositoryId : null,
          bindingEnvironment: request.environment,
          bindingBranch: branch,
          bindingBranchVerified: branchVerified,
          boundAt,
        },
      });
      await tx.auditLog.create({
        data: workspaceBindingAuditData(userId, session.spaceId, sessionId, {
          kind,
          environment: request.environment,
          workspaceId:
            request.environment === 'local' ? request.workspaceId : undefined,
          repositoryId:
            request.environment === 'cloud' ? request.repositoryId : undefined,
          branch,
        }),
      });
    });

    const binding: WorkspaceBinding =
      request.environment === 'local'
        ? {
            environment: 'local',
            workspaceId: request.workspaceId,
            label,
            branch,
            boundAt: boundAt.toISOString(),
            branchVerified,
          }
        : {
            environment: 'cloud',
            repositoryId: request.repositoryId,
            label,
            branch,
            boundAt: boundAt.toISOString(),
            branchVerified,
          };
    return { binding, scene: 'code' };
  }

  /** DELETE 解绑（幂等：未绑定也成功且不写审计）。 */
  async unbind(
    userId: string,
    sessionId: string,
  ): Promise<{ binding: null; scene: ConversationScene }> {
    const session = await this.requireOwnedSession(userId, sessionId);
    await this.assertSessionSpaceAccess(userId, session.spaceId);

    const environment = session.bindingEnvironment;
    if (environment === 'local' || environment === 'cloud') {
      await this.prisma.$transaction(async (tx) => {
        await tx.session.update({
          where: { id: sessionId },
          data: {
            workspaceId: null,
            bindingRepositoryId: null,
            bindingEnvironment: null,
            bindingBranch: null,
            bindingBranchVerified: false,
            boundAt: null,
          },
        });
        await tx.auditLog.create({
          data: workspaceBindingAuditData(userId, session.spaceId, sessionId, {
            kind: 'unbind',
            environment,
            workspaceId: session.workspaceId ?? undefined,
            repositoryId: session.bindingRepositoryId ?? undefined,
            branch: session.bindingBranch,
          }),
        });
      });
    }

    return {
      binding: null,
      scene: await deriveConversationScene(this.prisma, sessionId),
    };
  }

  private async requireOwnedSession(userId: string, sessionId: string) {
    const session = await this.prisma.session.findFirst({
      where: { id: sessionId, userId },
      select: {
        id: true,
        spaceId: true,
        status: true,
        workspaceId: true,
        bindingRepositoryId: true,
        bindingEnvironment: true,
        bindingBranch: true,
        bindingBranchVerified: true,
        boundAt: true,
      },
    });
    if (!session) {
      throw bindingError(
        NotFoundException,
        'SESSION_NOT_FOUND',
        `Session ${sessionId} not found`,
      );
    }
    return session;
  }

  private async assertSessionSpaceAccess(
    userId: string,
    spaceId: string,
  ): Promise<void> {
    try {
      await this.spaceService.assertAccess(userId, spaceId);
    } catch (error) {
      if (error instanceof ForbiddenException) {
        throw bindingError(
          ForbiddenException,
          'SPACE_ACCESS_DENIED',
          `User has no access to space ${spaceId}`,
        );
      }
      throw error;
    }
  }
}
