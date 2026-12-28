/**
 * audit.service.ts —— Phase 7 7b：审计日志。
 * 记录"谁、在哪个 Space、因何授权、用了什么输入"（工具写操作/审批/授权变更），
 * 查询侧强制：spaceId 必须调用者可访问；actorUserId 过滤仅限本人。
 */
import { Injectable, Inject, Optional, ForbiddenException } from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';
import { SpaceService } from '../space/space.service';

export const ESCALATION_ACTION = 'conversation.escalation';
export const CLASSIFIER_ACTION = 'permission.auto_classifier';
export const LOCAL_RUN_ACTION = 'local.run';
export const LOCAL_TOOL_ACTION = 'local.tool_execution';
export const LOCAL_APPROVAL_ACTION = 'local.approval';

export type LocalRunEventKind =
  | 'run-started' | 'tool' | 'classifier' | 'approval'
  | 'run-completed' | 'run-error';

/** Metadata-only local run event reported by Desktop after a local run. */
export interface LocalRunEventInput {
  kind: LocalRunEventKind;
  toolName?: string | null;
  ok?: boolean;
  approved?: boolean;
  ruleScope?: string;
  feedbackPresent?: boolean;
  outcome?: string;
  reason?: string;
  model?: string;
  priceTier?: string;
  permissionMode?: string;
  sandboxAvailable?: boolean;
  worktree?: boolean;
  delegateTask?: boolean;
  /** Bounded subagent-load diagnostic cause (run-started only). */
  delegationError?: string;
  latencyMs?: number;
  stage?: number;
  paused?: boolean;
  consecutiveBlocks?: number;
  totalBlocks?: number;
  consecutiveNoVerdict?: number;
  toolCount?: number;
}

export interface EscalationRecordInput {
  kind: 'escalate' | 'pullback' | 'prompt';
  from: 'chat' | 'work';
  to: 'chat' | 'work';
  trigger: 'model' | 'user';
  sessionId?: string | null;
  runId?: string | null;
  toolName?: string | null;
}

export interface AuditRecordInput {
  actorUserId: string;
  action: string;
  spaceId: string;
  sessionId?: string | null;
  runId?: string | null;
  toolName?: string | null;
  inputJson?: unknown;
  authorization?: string | null;
}

@Injectable()
export class AuditService {
  constructor(
    @Inject('PRISMA_CLIENT') private readonly prisma: PrismaClient,
    @Optional() private readonly spaceService?: SpaceService,
  ) {}

  /**
   * Record an audit entry. Pass a transaction client to make the audit row
   * commit or roll back together with the change it describes (permission
   * settings updates must not persist without their audit record).
   */
  async record(data: AuditRecordInput, client?: Prisma.TransactionClient): Promise<{ id: string }> {
    return (client ?? this.prisma).auditLog.create({
      data: {
        actorUserId: data.actorUserId,
        action: data.action,
        spaceId: data.spaceId,
        sessionId: data.sessionId ?? null,
        runId: data.runId ?? null,
        toolName: data.toolName ?? null,
        inputJson:
          data.inputJson === undefined ? undefined : (data.inputJson as object),
        authorization: data.authorization ?? null,
      },
      select: { id: true },
    });
  }

  /**
   * Record a conversation escalation / user correction for shadow
   * observation. Metadata only; never stores message text.
   */
  async recordEscalation(userId: string, spaceId: string, event: EscalationRecordInput) {
    if (this.spaceService) {
      await this.spaceService.requireAccessibleSpace(userId, spaceId);
    }
    return this.record({
      actorUserId: userId,
      action: ESCALATION_ACTION,
      spaceId,
      sessionId: event.sessionId ?? null,
      runId: event.runId ?? null,
      toolName: event.toolName ?? null,
      inputJson: {
        kind: event.kind, from: event.from, to: event.to,
        trigger: event.trigger, sessionId: event.sessionId ?? null,
      },
      authorization: event.trigger === 'user' ? 'user-correction' : 'model-escalation',
    });
  }

  /**
   * Record Desktop local-run audit events (batch 4 audit return).
   * Classifier verdicts reuse the classifier action so the existing
   * observability UI shows local and cloud verdicts together; a run
   * that registered tools also records a conversation escalation with
   * the same shape as Gateway runs. Metadata only: callers whitelist
   * fields, message text and tool input are never accepted here.
   */
  async recordLocalRun(
    userId: string,
    spaceId: string,
    input: { sessionId?: string | null; runId: string; events: LocalRunEventInput[] },
  ) {
    if (this.spaceService) {
      await this.spaceService.requireAccessibleSpace(userId, spaceId);
    }
    // #3: a session the Gateway knows must belong to the caller in this
    // space, and a local run touches its updatedAt so the sidebar order
    // follows local activity (local turns themselves never sync). A
    // sessionId the Gateway has never seen is a pure Desktop local
    // session (history lives in ~/.ocean/sessions and never syncs):
    // record the audit rows with the id as correlation only, without
    // touching any session row. AuditLog.sessionId has no FK by design.
    if (input.sessionId) {
      const session = await this.prisma.session.findFirst({
        where: { id: input.sessionId },
        select: { id: true, userId: true, spaceId: true },
      });
      if (session) {
        if (session.userId !== userId || session.spaceId !== spaceId) {
          throw new ForbiddenException(
            'Local run session does not belong to current user',
          );
        }
        await this.prisma.session.update({
          where: { id: input.sessionId },
          data: { updatedAt: new Date() },
        });
      }
    }
    let recorded = 0;
    for (const event of input.events) {
      const base = {
        actorUserId: userId, spaceId,
        sessionId: input.sessionId ?? null, runId: input.runId,
        toolName: event.toolName ?? null,
      };
      if (event.kind === 'classifier') {
        await this.record({ ...base, action: CLASSIFIER_ACTION,
          inputJson: { outcome: event.outcome, reason: event.reason ?? '',
            model: event.model, latencyMs: event.latencyMs, stage: event.stage,
            paused: event.paused === true,
            consecutiveBlocks: event.consecutiveBlocks ?? 0,
            totalBlocks: event.totalBlocks ?? 0,
            consecutiveNoVerdict: event.consecutiveNoVerdict ?? 0, source: 'desktop-local' },
          authorization: 'auto-classifier' });
      } else if (event.kind === 'tool') {
        await this.record({ ...base, action: LOCAL_TOOL_ACTION,
          inputJson: { ok: event.ok === true, source: 'desktop-local' },
          authorization: 'local-authorization-chain' });
      } else if (event.kind === 'approval') {
        await this.record({ ...base, action: LOCAL_APPROVAL_ACTION,
          inputJson: { approved: event.approved === true, source: 'desktop-local',
            ...(event.ruleScope ? { ruleScope: event.ruleScope } : {}),
            feedbackPresent: event.feedbackPresent === true },
          authorization: event.approved ? 'user-approval' : 'user-denial' });
      } else {
        await this.record({ ...base, action: LOCAL_RUN_ACTION,
          inputJson: { kind: event.kind, model: event.model,
            priceTier: event.priceTier, permissionMode: event.permissionMode,
            sandboxAvailable: event.sandboxAvailable,
            worktree: event.worktree === true,
            delegateTask: event.delegateTask === true,
            ...(event.delegationError
              ? { delegationError: event.delegationError } : {}),
            toolCount: event.toolCount, source: 'desktop-local' },
          authorization: 'desktop-local' });
        if (event.kind === 'run-started' && (event.toolCount ?? 0) > 0) {
          await this.recordEscalation(userId, spaceId, {
            kind: 'escalate', from: 'chat', to: 'work', trigger: 'model',
            sessionId: input.sessionId ?? null, runId: input.runId,
          });
        }
      }
      recorded += 1;
    }
    return { recorded };
  }

  /**
   * 查询审计。spaceId 缺省 → 调用者可访问的全部空间；actorUserId 仅限本人。
   * 跨 Space / 他人操作日志一律不可见。
   */
  async list(userId: string, opts: { spaceId?: string; limit?: number; action?: string } = {}) {
    const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
    let spaces: string[];
    if (opts.spaceId) {
      if (this.spaceService) {
        await this.spaceService.requireAccessibleSpace(userId, opts.spaceId); // 404/403
      }
      spaces = [opts.spaceId];
    } else {
      const memberships = await this.prisma.membership.findMany({
        where: { userId, status: 'active' },
        select: { spaceId: true },
      });
      spaces = memberships.map((m) => m.spaceId);
    }
    return this.prisma.auditLog.findMany({
      where: {
        spaceId: { in: spaces },
        actorUserId: userId,
        ...(opts.action ? { action: opts.action } : {}),
      },
      orderBy: { createdAt: 'desc' },
      take: limit,
    });
  }
}
