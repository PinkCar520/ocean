import { intersectGatewayToolNames, planningUnrestricted } from '../config/gateway-product-profile';
import { selectedRunSkillMetadata, selectedSkillActivationRequest, validateSkillActivationPolicy, SKILL_ACTIVATION_APPROVAL } from './selected-run-skills';
import { PermissionService, isPermissionMode } from '../skill/permission.service';
import { runInteractionMode } from '../worker/run-permission';
import { AuditService } from '../audit/audit.service';
import { isPermissionSettings, preciseAllowRulePattern } from '@ocean/core';
import { isDeepStrictEqual } from 'node:util';
import { isRunInquiryTool, runInquiryResponseSchema, parseStoredRunInquiry } from './run-inquiry';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';
import { createHash } from 'crypto';
import { AskUserQuestionTool, canAskUserQuestion, resolveUserQuestions, EnterPlanModeTool, ExitPlanModeV2Tool, resolveHostedPlanEntry, resolveHostedPlanReview, selectHostedPlanReviewMode, resolvePlanReview, recordSubagentLifecycle, recordApprovalCancellation, recordApprovalLifecycle, canonicalPermissionInput, replayRuntime, estimateCost, priceTierAt, parseModelRoutingConfig, priceCalendarFromConfig, BUILTIN_PRICE_CALENDAR } from '@ocean/core';
import { PrismaRuntimeEventStore } from './runtime-event-store';
import { settleCoreInquiry, cancelCoreInquiry, isJournaledInquiry } from './core-inquiry';
import {
  agentRunSchema,
  runToolNamesSchema,
  runEventSchema,
  runSnapshotSchema,
  toolCallSchema,
  toolRequestedMessageSchema,
  type AgentRun,
  type CreateRunRequest,
  type OloAgentTurn,
  type RunEvent,
  type RunSnapshot,
  type ServerTodo,
  type TodoMeasurementRecord,
  type ToolCall,
} from '@ocean/contracts';
import {
  TODO_MEASUREMENT_ACTION,
  TODO_METADATA_KEY,
  deriveTodoSnapshot,
  parseStoredTodo,
  todoFromApprovedPlan,
  todoMeasurement,
  todoMeasurementFingerprint,
} from './todo';
import { OutboxService } from './outbox.service';
import { ArtifactStore } from '../artifact/artifact.store';
import { MetricsService } from '../obs/metrics.service';
import { SpaceService } from '../space/space.service';
import {
  LIFE_PERMISSION_PROFILE,
  OLO_LIFE_TOOL_NAMES,
  isLifeForcedConfirmationRuleId,
} from '../olo/olo-life-policy';

const CANCELLABLE_STATUSES = new Set([
  'queued',
  'running',
  'waiting_for_approval',
  'waiting_for_input',
  'paused',
]);

/** retry：终态/异常终止后重新执行整个模型步骤。 */
const RETRYABLE_STATUSES = new Set(['failed', 'cancelled', 'paused']);

/** resume：暂停/等待类状态恢复执行（waiting_for_approval 的续跑由审批决策端点处理）。 */
const RESUMABLE_STATUSES = new Set(['paused', 'waiting_for_input']);

@Injectable()
export class RunService {
  constructor(
    @Inject('PRISMA_CLIENT') private readonly prisma: PrismaClient,
    private readonly outbox: OutboxService,
    private readonly spaceService: SpaceService,
    private readonly artifactStore: ArtifactStore,
    private readonly metrics: MetricsService,
    private readonly permissions: PermissionService = new PermissionService(undefined, undefined, prisma),
    @Optional() private readonly audit?: AuditService,
  ) {}

  async list(userId: string, spaceId?: string, priority?: CreateRunRequest['priority']): Promise<AgentRun[]> {
    if (spaceId) await this.spaceService.requireAccessibleSpace(userId, spaceId);
    const runs = await this.prisma.agentRun.findMany({
      where: { userId, spaceId, priority },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 100,
    });
    return runs.map((run) => this.toContract(run));
  }

  async create(
    userId: string,
    request: CreateRunRequest,
  ): Promise<RunSnapshot> {
    if (request.idempotencyKey) {
      const existing = await this.prisma.agentRun.findUnique({
        where: {
          userId_idempotencyKey: {
            userId,
            idempotencyKey: request.idempotencyKey,
          },
        },
      });
      if (existing) return this.get(existing.id, userId);
    }

    // Phase 5：Run 必须归属存在的 Space，且用户可访问（隔离边界）；
    // spaceType 以 Space 表为准（不信任客户端传入的 type，避免与 Space.type 不一致）。
    const spaceRef = await this.spaceService.requireAccessibleSpace(
      userId,
      request.space.id,
    );

    const snapshot = await this.prisma.$transaction(tx => this.createInTransaction(tx, userId, request, spaceRef));
    this.recordCommittedRun(snapshot);
    return snapshot;
  }

  /** Bind the external correlation ID to a server-owned Session. Use the
   * existing durable Run/Outbox and Worker conversation path. */
  async createOloTurn(userId: string, spaceId: string, turn: OloAgentTurn): Promise<RunSnapshot> {
    const space = await this.spaceService.requireAccessibleSpace(userId, spaceId);
    if (space.type !== 'life') throw new ForbiddenException('OLO Agent Host requires an accessible Life Space.');
    const identity: Record<string, string> = { subjectId: turn.subjectId, sourceBodyId: turn.sourceBodyId,
      sessionId: turn.sessionId, turnId: turn.turnId, kind: turn.kind,
      intentId: turn.intentId ?? '' };
    const idempotencyKey = 'olo-turn:' + createHash('sha256')
      .update(JSON.stringify([turn.subjectId, turn.sourceBodyId, turn.turnId])).digest('hex');
    const sessionId = 'olo-session:' + createHash('sha256')
      .update(JSON.stringify([userId, space.id, turn.subjectId, turn.sourceBodyId, turn.sessionId])).digest('hex');
    const existingRun = () => this.prisma.agentRun.findUnique({
      where: { userId_idempotencyKey: { userId, idempotencyKey } }, select: { id: true },
    });
    let snapshot: RunSnapshot;
    let created = false;
    const prior = await existingRun();
    if (prior) {
      // Preserve the existing receipt for pre-Session releases as well.
      snapshot = await this.get(prior.id, userId);
    } else try {
      const result = await this.prisma.$transaction(async tx => {
        // Native upsert plus row lock serializes new OLO turns of the same
        // conversation. Never accept a caller-supplied Gateway Session ID.
        await tx.session.upsert({
          where: { id: sessionId },
          create: { id: sessionId, userId, spaceId: space.id, channel: 'olo', title: 'OLO' },
          update: {},
        });
        const locked = await tx.$queryRaw<{ id: string; userId: string; spaceId: string; channel: string; status: string }[]>
          `SELECT id, "userId", "spaceId", channel, status FROM sessions WHERE id = ${sessionId} FOR UPDATE`;
        const session = locked[0];
        if (!session || session.userId !== userId || session.spaceId !== space.id ||
            session.channel !== 'olo' || session.status !== 'active')
          throw new ForbiddenException('OLO conversation is unavailable.');
        const duplicate = await tx.agentRun.findUnique({
          where: { userId_idempotencyKey: { userId, idempotencyKey } }, select: { id: true },
        });
        if (duplicate) return { existingId: duplicate.id };
        const sessionScope = { userId, spaceId: space.id, parentRunId: null,
          metadata: { path: ['sessionId'], equals: sessionId } };
        const active = await tx.agentRun.findFirst({
          where: { ...sessionScope, status: { in: [...CANCELLABLE_STATUSES] } }, select: { id: true },
        });
        if (active) throw new ConflictException('An OLO conversation turn is still active.');
        // Use only committed OLO replies and their owned user messages, not
        // arbitrary client history. Bound the durable context before projection.
        const previous = await tx.agentRun.findMany({
          where: { ...sessionScope, status: 'succeeded',
            AND: [{ metadata: { path: ['productProfile'], equals: 'olo' } }] },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 20,
          select: { id: true, metadata: true },
        });
        const history: { id: string; parentId: string | null; role: string; text: string }[] = [];
        let parentId: string | null = null;
        for (const run of previous.reverse()) {
          const priorMetadata = run.metadata as { chatUserMessageId?: unknown; oloTurn?: Record<string, unknown> } | null;
          if (priorMetadata?.oloTurn?.subjectId !== turn.subjectId ||
              priorMetadata?.oloTurn?.sourceBodyId !== turn.sourceBodyId ||
              priorMetadata?.oloTurn?.sessionId !== turn.sessionId ||
              typeof priorMetadata.chatUserMessageId !== 'string') continue;
          const question = await tx.message.findFirst({
            where: { id: priorMetadata.chatUserMessageId, sessionId, role: 'user' },
          });
          if (!question) continue;
          const replies = await tx.message.findMany({
            where: { sessionId, parentId: question.id, role: 'assistant' },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 20,
          });
          const reply = replies.find(message => Array.isArray(message.parts) &&
            message.parts.some(part => part !== null && typeof part === 'object' && !Array.isArray(part) &&
              part.completedRunId === run.id));
          if (!reply || !reply.content.trim()) continue;
          for (const message of [question, reply]) history.push({
            id: message.id, parentId: message.parentId, role: message.role, text: message.content.slice(0, 8_000),
          });
          parentId = reply.id;
        }
        const message = await tx.message.create({ data: {
          sessionId, parentId, role: 'user', content: turn.text,
        } });
        await tx.session.update({ where: { id: sessionId }, data: { updatedAt: new Date() } });
        const request: CreateRunRequest = {
          space: { id: space.id, type: 'life' }, input: turn.text, idempotencyKey,
          metadata: { productProfile: 'olo', oloTurn: identity, nonInteractive: true,
            // Life-scene execution (docs/specs/memory.md + docs/specs/olo-device.md): unified
            // memory plus registered device tools, conservative
            // permission profile, all server-stamped.
            lifePermissionProfile: LIFE_PERMISSION_PROFILE,
            toolNames: [...OLO_LIFE_TOOL_NAMES],
            sessionId, chatUserMessageId: message.id, chatHistory: history },
        };
        return { snapshot: await this.createInTransaction(tx, userId, request, space, true) };
      });
      if ('existingId' in result && result.existingId) snapshot = await this.get(result.existingId, userId);
      else if ('snapshot' in result && result.snapshot) { snapshot = result.snapshot; created = true; }
      else throw new Error('Missing OLO Run transaction result');
    } catch (error) {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') throw error;
      const winner = await existingRun();
      if (!winner) throw error;
      snapshot = await this.get(winner.id, userId);
    }
    if (created) this.recordCommittedRun(snapshot);
    const metadata = snapshot.run.metadata;
    const stored = metadata?.oloTurn as Record<string, unknown> | undefined;
    const expectedTools = intersectGatewayToolNames([...OLO_LIFE_TOOL_NAMES])
      ?? [...OLO_LIFE_TOOL_NAMES];
    if (snapshot.run.space.id !== space.id || snapshot.run.space.type !== 'life' ||
        snapshot.run.input !== turn.text || metadata?.productProfile !== 'olo' ||
        metadata?.lifePermissionProfile !== LIFE_PERMISSION_PROFILE ||
        metadata?.nonInteractive !== true || !Array.isArray(metadata.toolNames) ||
        metadata.toolNames.length !== expectedTools.length ||
        metadata.toolNames.some((name, index) => name !== expectedTools[index]) ||
        !stored || Object.keys(stored).length !== Object.keys(identity).length ||
        Object.entries(identity).some(([key, value]) => stored[key] !== value))
      throw new ConflictException('OLO turn identity already used with a different request.');
    return snapshot;
  }

  /** Count only newly created Runs, after storage and its Outbox commit. */
  recordCommittedRun(snapshot: RunSnapshot): void {
    this.metrics.inc('run.created', { spaceId: snapshot.run.space.id });
  }

  /** Caller owns the transaction and records the metric only after commit. */
  async createInTransaction(
    transaction: Prisma.TransactionClient,
    userId: string,
    request: CreateRunRequest,
    spaceRef: { id: string; type: string },
    // Only createOloTurn may stamp the life-scene markers; every other
    // caller has them stripped below as forged client metadata.
    oloTurnStamp = false,
  ): Promise<RunSnapshot> {
    if (request.metadata && ['approvedPlanDigest', 'hostedPlan'].some(key => Object.hasOwn(request.metadata!, key)))
      throw new BadRequestException('Plan approval is assigned by the host.');
    const requested = runToolNamesSchema.safeParse(request.metadata?.toolNames);
    if (!requested.success) throw new BadRequestException('Invalid Run tool scope.');
    const effective = intersectGatewayToolNames(requested.data);
    // A3: the session permission mode is server-owned. Any client-supplied
    // interactionMode is discarded here (the single Run-creation choke
    // point); the mode is stamped only from the caller's own non-local,
    // non-CLI-sync Session row.
    const { interactionMode: _forgedMode, interactionModeSource: _forgedSource,
      [TODO_METADATA_KEY]: _forgedTodo, ...restMetadata } =
      (request.metadata ?? {}) as Record<string, unknown>;
    const clientMetadata = oloTurnStamp ? restMetadata : (() => {
      const { productProfile: _forgedProfile,
        lifePermissionProfile: _forgedLifeProfile,
        oloTurn: _forgedOloTurn, ...stripped } = restMetadata;
      return stripped;
    })();
    let sessionMode: 'manual' | 'auto' | 'bypass' | undefined;
    if (typeof clientMetadata.sessionId === 'string' && clientMetadata.sessionId) {
      const session = await transaction.session.findFirst({
        where: { id: clientMetadata.sessionId, userId },
        select: { permissionMode: true, executionEnvironment: true, cliSessionId: true, cliSyncEnabled: true },
      });
      if (session && session.executionEnvironment !== 'local'
        && !(session.cliSessionId && session.cliSyncEnabled)
        && isPermissionMode(session.permissionMode)) {
        sessionMode = session.permissionMode;
      }
    }
    const stamped = {
      ...clientMetadata,
      ...(sessionMode && { interactionMode: sessionMode, interactionModeSource: 'session' }),
    };
    const metadata = (request.metadata === undefined && !sessionMode && effective === undefined
      ? undefined
      : effective === undefined ? stamped : { ...stamped, toolNames: effective }) as typeof request.metadata;
    await this.permissions.ensureUserPolicy(userId);
    const selected = await selectedRunSkillMetadata(transaction, userId, metadata,
      slug => this.permissions.evaluateToolDecision(userId, 'activate_skill', { skill_name: slug }, undefined, sessionMode));
    const prepared = selected && typeof selected === 'object' && !Array.isArray(selected) &&
      (selected as Prisma.InputJsonObject).selectedSkillActivationPolicyVersion !== undefined
      ? { ...(selected as Prisma.InputJsonObject), selectedSkillActivationApprovalId: crypto.randomUUID() } : selected;
    const run = await transaction.agentRun.create({
      data: {
        userId,
        spaceId: spaceRef.id,
        spaceType: spaceRef.type,
        input: request.input,
        status: 'queued',
        priority: request.priority ?? 'interactive',
        idempotencyKey: request.idempotencyKey,
        metadata: prepared,
      },
    });
    const event = runEventSchema.parse({
      id: crypto.randomUUID(),
      runId: run.id,
      sequence: 0,
      occurredAt: run.createdAt.toISOString(),
      type: 'run.created',
      status: 'queued',
    });
    await transaction.runEvent.create({
      data: {
        id: event.id,
        runId: run.id,
        sequence: event.sequence,
        type: event.type,
        payload: event as Prisma.InputJsonValue,
        occurredAt: new Date(event.occurredAt),
      },
    });
    const activation = selectedSkillActivationRequest(prepared, run.id);
    if (activation) {
      // Do not publish a model delivery until the user approves the frozen
      // command list. Existing RunApproval and expiry/cancellation own this gate.
      const now = run.createdAt;
      const approvalExpiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
      await transaction.runStep.create({ data: {
        id: activation.approvalId, runId: run.id, seq: 1, kind: 'approval', status: 'started',
        input: activation.toolCall as Prisma.InputJsonObject,
      } });
      await transaction.runApproval.create({ data: {
        id: activation.approvalId, runId: run.id, userId, toolCallId: activation.toolCall.id,
        toolName: activation.toolCall.name, args: activation.toolCall.input as Prisma.InputJsonObject,
        source: 'run', scope: 'once', policyVersion: activation.version, argsHash: activation.argsHash,
        expiresAt: approvalExpiresAt,
      } });
      const waiting = await transaction.agentRun.update({ where: { id: run.id }, data: { status: 'waiting_for_approval' } });
      const events = [event,
        runEventSchema.parse({ id: crypto.randomUUID(), runId: run.id, sequence: 1, occurredAt: now.toISOString(),
          type: 'run.step_started', step: { id: activation.approvalId, runId: run.id, seq: 1, kind: 'approval', status: 'started', input: activation.toolCall, startedAt: now.toISOString() } }),
        runEventSchema.parse({ id: crypto.randomUUID(), runId: run.id, sequence: 2, occurredAt: now.toISOString(),
          type: 'approval.requested', approval: { id: activation.approvalId, runId: run.id, toolCallId: activation.toolCall.id,
            status: 'pending', scope: 'once', policyVersion: activation.version,
            expiresAt: approvalExpiresAt.toISOString() } }),
        runEventSchema.parse({ id: crypto.randomUUID(), runId: run.id, sequence: 3, occurredAt: now.toISOString(),
          type: 'run.status_changed', status: 'waiting_for_approval' }),
      ];
      for (const item of events.slice(1)) await transaction.runEvent.create({ data: {
        id: item.id, runId: run.id, sequence: item.sequence, type: item.type,
        payload: item as Prisma.InputJsonValue, occurredAt: new Date(item.occurredAt),
      } });
      return runSnapshotSchema.parse({ run: this.toContract(waiting), events });
    }
    await this.outbox.enqueueRunRequested(
      transaction,
      { version: 1, runId: run.id, userId },
      priorityRankOf(run.priority),
    );
    return runSnapshotSchema.parse({ run: this.toContract(run), events: [event] });
  }

  async get(id: string, userId: string): Promise<RunSnapshot> {
    const run = await this.prisma.agentRun.findUnique({
      where: { id },
      include: { events: { orderBy: { sequence: 'asc' } } },
    });
    if (!run) throw new NotFoundException(`Run ${id} not found`);
    if (run.userId !== userId)
      throw new ForbiddenException(`Run ${id} does not belong to current user`);

    return runSnapshotSchema.parse({
      run: this.toContract(run),
      events: run.events.map(event => this.decodeRunEvent(run.id, event)),
    });
  }

  /**
   * retry：将 failed/cancelled/paused 的 Run 重新入队执行（Phase 3 尾项：resume/retry 产品 API）。
   * 事务内置 queued + 追加 run.status_changed 事件 + 幂等投递 run.requested
   * （run-runner 重跑时新建 model_call 步骤，失败步骤保留审计）。
   */
  async retry(id: string, userId: string): Promise<RunSnapshot> {
    return this.requeueRun(id, userId, RETRYABLE_STATUSES, 'retry');
  }

  /**
   * resume：将 paused/waiting_for_input 的 Run 恢复入队执行（同上语义）。
   * waiting_for_approval 的续跑走 POST /api/runs/:id/approvals/:approvalId/decide。
   */
  async resume(id: string, userId: string): Promise<RunSnapshot> {
    return this.requeueRun(id, userId, RESUMABLE_STATUSES, 'resume');
  }

  async getPendingChatInteraction(sessionId: string, userId: string, userMessageIds: string[]) {
    if (!userMessageIds.length) return null;
    const run = await this.prisma.agentRun.findFirst({
      where: {
        userId, parentRunId: null, status: { in: ['waiting_for_approval', 'waiting_for_input'] },
        AND: [
          { metadata: { path: ['sessionId'], equals: sessionId } },
          { OR: userMessageIds.map(id => ({ metadata: { path: ['chatUserMessageId'], equals: id } })) },
        ],
      },
      orderBy: { createdAt: 'desc' },
      select: { id: true, status: true, metadata: true },
    });
    if (!run) return null;
    if (run.status === 'waiting_for_input') {
      const step = await this.prisma.runStep.findFirst({
        where: { runId: run.id, kind: 'tool_call', status: 'started', checkpoint: { path: ['inquiry'], equals: true } },
        select: { input: true },
      });
      const call = toolCallSchema.safeParse(step?.input);
      if (!call.success || !isRunInquiryTool(call.data.name)) return null;
      const inquiry = parseStoredRunInquiry(call.data.name, call.data.input);
      return inquiry.success ? {
        kind: 'inquiry', data: { runId: run.id, toolCallId: call.data.id, ...inquiry.data,
          ...(call.data.name === ExitPlanModeV2Tool.name && { interactionMode:
            runInteractionMode(run.metadata) ?? 'manual' }) },
      } : null;
    }
    const approval = await this.prisma.runApproval.findFirst({
      where: { runId: run.id, userId, status: 'pending', OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] },
      orderBy: { createdAt: 'desc' }, select: { id: true, toolName: true, args: true, expiresAt: true, policyRuleId: true },
    });
    // expiresAt as epoch ms, the ApprovalCard countdown input (A8).
    const forcedConfirmation = approval && isLifeForcedConfirmationRuleId(approval.policyRuleId)
      ? approval.policyRuleId!.endsWith(':payment') ? 'payment' as const : 'message' as const
      : undefined;
    const rulePattern = approval && !forcedConfirmation
      ? preciseAllowRulePattern(approval.toolName, approval.args) : undefined;
    return approval ? { kind: 'approval', data: { runId: run.id, id: approval.id,
      toolName: approval.toolName, args: approval.args,
      ...(forcedConfirmation ? { forcedConfirmation } : {}),
      ...(rulePattern ? { rulePattern } : {}),
      ...(approval.expiresAt ? { expiresAt: approval.expiresAt.getTime() } : {}) } } : null;
  }

  /** Owner-only transport for a mode selection, never a plan approval. */
  async selectPlanReviewMode(runId: string, userId: string, toolCallId: string, body: unknown) {
    if (!body || typeof body !== 'object' || Array.isArray(body) ||
        Object.keys(body).length !== 2 || !Object.hasOwn(body,'interactionMode') || !Object.hasOwn(body,'digest'))
      throw new BadRequestException('Invalid plan mode selection');
    const { interactionMode, digest } = body as {interactionMode: unknown; digest: unknown};
    if (!isPermissionMode(interactionMode) || typeof digest !== 'string')
      throw new BadRequestException('Invalid plan mode selection');
    await this.permissions.ensureUserPolicy(userId);
    return this.prisma.$transaction(async tx => {
      const run = await tx.agentRun.findFirst({where:{id:runId,userId}});
      if (!run) throw new NotFoundException('Run not found');
      if (run.status !== 'waiting_for_input' || run.parentRunId) throw new ConflictException('Plan review is no longer pending.');
      const step = await tx.runStep.findFirst({where:{runId,kind:'tool_call',status:'started',
        checkpoint:{path:['inquiry'],equals:true},input:{path:['id'],equals:toolCallId}}});
      const call = toolCallSchema.safeParse(step?.input);
      if (!step || !call.success || call.data.name !== ExitPlanModeV2Tool.name) throw new ConflictException('Plan review is no longer pending.');
      const inquiry = parseStoredRunInquiry(call.data.name,call.data.input);
      if (!inquiry.success || !('planReview' in inquiry.data) || inquiry.data.planReview.digest !== digest)
        throw new ConflictException('Plan review has changed.');
      const metadata = run.metadata as Prisma.JsonObject | null;
      const selection = selectHostedPlanReviewMode({runId,reviewId:toolCallId,review:inquiry.data.planReview,
        context:{metadata,isSubagent:false,unrestricted:planningUnrestricted(intersectGatewayToolNames(runToolNamesSchema.parse(metadata?.toolNames)))},
        selection:interactionMode,policy:{mode:this.permissions.getMode(userId,interactionMode),autoPolicies:this.permissions.getAutoPolicies(userId,interactionMode)},
        decision:{...this.permissions.evaluateToolDecision(userId,ExitPlanModeV2Tool.name,{},undefined,interactionMode),
          policyVersion:this.permissions.getPlanPolicyVersion(userId)}});
      if (!selection.ok || !metadata) throw new ConflictException('Plan review or policy has changed.');
      // Serialize against the same pending step used by answerInquiry; do not
      // settle it or enqueue anything. CAS prevents overwriting newer metadata.
      const pending = await tx.runStep.updateMany({where:{id:step.id,runId,status:'started',
        input:{equals:step.input as Prisma.InputJsonValue}},data:{status:'started'}});
      if (pending.count !== 1) throw new ConflictException('Plan review is no longer pending.');
      const changed = await tx.agentRun.updateMany({where:{id:runId,userId,status:'waiting_for_input',
        metadata:{equals:metadata as Prisma.InputJsonValue}},
        data:{metadata:{...metadata,interactionMode:selection.interactionMode,interactionModeSource:'plan-review'} as Prisma.InputJsonObject}});
      if (changed.count !== 1) throw new ConflictException('Plan review or selection changed; retry.');
      return {interactionMode:selection.interactionMode};
    });
  }

  async answerInquiry(runId: string, userId: string, toolCallId: string, body: unknown) {
    const response = runInquiryResponseSchema.safeParse(body);
    if (!response.success) throw new BadRequestException('Invalid inquiry response');
    await this.permissions.ensureUserPolicy(userId);
    return this.prisma.$transaction(async tx => {
      const run = await tx.agentRun.findFirst({ where: { id: runId, userId } });
      if (!run) throw new NotFoundException('Run not found');
      const step = await tx.runStep.findFirst({
        where: { runId, kind: 'tool_call', checkpoint: { path: ['inquiry'], equals: true },
          input: { path: ['id'], equals: toolCallId } },
      });
      const call = toolCallSchema.safeParse(step?.input);
      if (!step || !call.success || !isRunInquiryTool(call.data.name)) throw new NotFoundException('Inquiry not found');
      if (step.status === 'succeeded') {
        if (('planReview' in call.data.input || 'planEntry' in call.data.input || call.data.name === AskUserQuestionTool.name) && !isDeepStrictEqual(step.output, response.data))
          throw new ConflictException('This inquiry was already answered or plan version was already reviewed.');
        return { accepted: true };
      }
      if (run.status !== 'waiting_for_input' || step.status !== 'started') {
        throw new BadRequestException('Inquiry is no longer pending');
      }
      const pendingInquiry = parseStoredRunInquiry(call.data.name, call.data.input);
      if (!pendingInquiry.success) throw new BadRequestException('Invalid pending inquiry');
      const inquiry = pendingInquiry.data;
      let updatedMetadata: Prisma.InputJsonObject | undefined;
      if ('planEntry' in inquiry) {
        const metadata = run.metadata as Prisma.JsonObject | null;
        if (call.data.name !== EnterPlanModeTool.name) throw new ConflictException('Invalid plan entry tool.');
        const context = { metadata, isSubagent: Boolean(run.parentRunId),
          unrestricted: planningUnrestricted(intersectGatewayToolNames(runToolNamesSchema.parse(metadata?.toolNames))) };
        const sessionMode = runInteractionMode(metadata);
        const resolution = resolveHostedPlanEntry({
          runId, context, policy: { mode: this.permissions.getMode(userId, sessionMode), autoPolicies: this.permissions.getAutoPolicies(userId, sessionMode) },
          decision: { ...this.permissions.evaluateToolDecision(userId, EnterPlanModeTool.name, {}, undefined, sessionMode),
            policyVersion: this.permissions.getPlanPolicyVersion(userId) },
          expectedVersion: inquiry.planEntry.policyVersion, response: response.data,
        });
        if (!resolution.ok) {
          if (resolution.reason === 'invalid') throw new BadRequestException(resolution.message);
          throw new ConflictException(resolution.message);
        }
        if (resolution.decision === 'enter') {
          const { approvedPlanDigest: _prior, ...retained } = metadata ?? {};
          // A new planning round clears the previous plan's todo declaration
          // (AGP/SOP declarations survive: they are not plan projections).
          if (parseStoredTodo(metadata)?.origin.kind === 'plan') delete retained[TODO_METADATA_KEY];
          updatedMetadata = { ...retained, reviewBeforeExecution: true, hostedPlan: resolution.plan };
        }
        const claimed = await tx.runStep.updateMany({
          where: { id: step.id, runId, status: 'started', input: { equals: step.input as Prisma.InputJsonValue } },
          data: { status: 'succeeded', output: response.data as Prisma.InputJsonValue, completedAt: new Date() },
        });
        if (claimed.count !== 1) throw new ConflictException('Plan entry is no longer pending.');
      } else if ('planReview' in inquiry) {
        const metadata = run.metadata as Prisma.JsonObject | null;
        // Canonical private-plan review is decided by Core; the old
        // explicit-review record is supported only at the persistence boundary.
        if (call.data.name !== ExitPlanModeV2Tool.name && metadata?.hostedPlan)
          throw new ConflictException('A private plan requires ExitPlanMode review.');
        if (call.data.name !== ExitPlanModeV2Tool.name && response.data.status === 'answered' && metadata?.nonInteractive)
          throw new ConflictException('An unattended run cannot acquire plan approval.');
        const resolution = call.data.name === ExitPlanModeV2Tool.name
          ? resolveHostedPlanReview({
            runId, reviewId: call.data.id, review: inquiry.planReview, response: response.data,
            context: { metadata, isSubagent: Boolean(run.parentRunId),
              unrestricted: planningUnrestricted(intersectGatewayToolNames(runToolNamesSchema.parse(metadata?.toolNames))) },
            policy: { mode: this.permissions.getMode(userId, runInteractionMode(metadata)), autoPolicies: this.permissions.getAutoPolicies(userId, runInteractionMode(metadata)) },
            decision: { ...this.permissions.evaluateToolDecision(userId, ExitPlanModeV2Tool.name, {}, undefined, runInteractionMode(metadata)),
              policyVersion: this.permissions.getPlanPolicyVersion(userId) },
          })
          : resolvePlanReview({
            runId, reviewId: call.data.id, plan: inquiry.planReview,
            reviewPending: metadata?.reviewBeforeExecution === true,
            planOnly: Boolean(metadata?.planOnly), isSubagent: Boolean(run.parentRunId),
            response: response.data,
          });
        if (!resolution.ok) {
          if (resolution.reason === 'stale') throw new ConflictException('Plan review has changed.');
          throw new BadRequestException('Invalid plan review decision.');
        }
        if (resolution.decision === 'approve') {
          const { hostedPlan: _document, ...retained } = metadata ?? {};
          // A9 todo producer: the approved plan becomes the persisted step
          // declaration in the same transaction as the approval. An AGP/SOP
          // declaration already on the Run takes precedence over the plan
          // projection. Evidence counts only from steps after this point.
          let todo = parseStoredTodo(metadata)?.origin.kind === 'agp'
            ? retained[TODO_METADATA_KEY] : undefined;
          if (todo === undefined) {
            const candidate = todoFromApprovedPlan(
              inquiry.planReview.text, inquiry.planReview.digest, 0, Date.now());
            if (candidate) {
              const lastStep = await tx.runStep.findFirst({
                where: { runId }, orderBy: { seq: 'desc' }, select: { seq: true },
              });
              todo = { ...candidate, producedAfterSeq: lastStep?.seq ?? 0 };
            } else {
              delete retained[TODO_METADATA_KEY];
            }
          }
          updatedMetadata = { ...retained, reviewBeforeExecution: false,
            approvedPlanDigest: inquiry.planReview.digest,
            ...(todo !== undefined && { [TODO_METADATA_KEY]: todo as Prisma.InputJsonValue }) };
        }
        // Claim this exact version before changing Run state. A concurrent reply
        // to a previous draft must never release the next review.
        const claimed = await tx.runStep.updateMany({
          where: { id: step.id, runId, status: 'started', input: { equals: step.input as Prisma.InputJsonValue } },
          data: { status: 'succeeded', output: response.data as Prisma.InputJsonValue, completedAt: new Date() },
        });
        if (claimed.count !== 1) throw new ConflictException('Plan review is no longer pending.');
        if (resolution.decision === 'cancel') {
          await settleCoreInquiry(tx, runId, call.data, step.checkpoint, response.data, true);
          await this.cancelInTransaction(tx, runId, userId);
          return { accepted: true };
        }
      } else if (call.data.name === AskUserQuestionTool.name) {
        if (!resolveUserQuestions(call.data.input, response.data)) throw new BadRequestException('Answers must match the pending questions');
        const metadata = run.metadata as Prisma.JsonObject | null;
        const checkpoint = step.checkpoint as Prisma.JsonObject | null;
        const decision = this.permissions.evaluateToolDecision(userId, call.data.name, call.data.input, undefined, runInteractionMode(metadata));
        const expectedVersion = checkpoint?.questionPolicyVersion;
        if (expectedVersion !== undefined && typeof expectedVersion !== 'string')
          throw new ConflictException('Invalid inquiry policy version.');
        if (!canAskUserQuestion({
          activeSession: !!metadata && typeof metadata.sessionId === 'string' &&
            typeof metadata.chatUserMessageId === 'string' && !metadata.nonInteractive && !run.parentRunId,
          mode: this.permissions.getMode(userId, runInteractionMode(metadata)), autoPolicies: this.permissions.getAutoPolicies(userId, runInteractionMode(metadata)), action: decision.action, policyVersion: decision.policyVersion,
          expectedVersion: typeof expectedVersion === 'string' ? expectedVersion : undefined,
        })) throw new ConflictException('User question permission changed or interaction is unavailable.');
      } else if (response.data.status === 'answered') {
        const answers = response.data.answers;
        if (Object.keys(answers).length !== inquiry.inquiries.length ||
            inquiry.inquiries.some(question => {
              const answer = answers[question.question];
              return !Object.hasOwn(answers, question.question) || typeof answer !== 'string' && (!Array.isArray(answer) || question.type !== 'multi_select' ||
                answer.some(option => !question.options?.includes(option)) || new Set(answer).size !== answer.length);
            })) throw new BadRequestException('Answers must match the pending questions');
      }
      const transitioned = await tx.agentRun.updateMany({
        where: { id: runId, userId, status: 'waiting_for_input',
          ...(call.data.name === ExitPlanModeV2Tool.name && run.metadata && {metadata:{equals:run.metadata as Prisma.InputJsonValue}}) },
        data: { status: 'queued', ...(updatedMetadata && { metadata: updatedMetadata }) },
      });
      if (!transitioned.count) {
        if ('planReview' in inquiry || 'planEntry' in inquiry) throw new ConflictException('Plan review is no longer pending.');
        const current = await tx.runStep.findUnique({ where: { id: step.id } });
        if (current?.status === 'succeeded') return { accepted: true };
        throw new BadRequestException('Inquiry is no longer pending');
      }
      if (!('planReview' in inquiry) && !('planEntry' in inquiry)) await tx.runStep.update({ where: { id: step.id }, data: {
        status: 'succeeded', output: response.data as Prisma.InputJsonValue, completedAt: new Date(),
      } });
      await settleCoreInquiry(tx, runId, call.data, step.checkpoint, response.data);
      const event = runEventSchema.parse({
        id: crypto.randomUUID(), runId, sequence: await this.nextRunSequence(tx, runId),
        occurredAt: new Date().toISOString(), type: 'run.status_changed', status: 'queued',
      });
      await tx.runEvent.create({ data: { id: event.id, runId, sequence: event.sequence,
        type: event.type, payload: event as Prisma.InputJsonValue, occurredAt: new Date(event.occurredAt) } });
      await this.outbox.enqueueRunRequested(tx, { version: 1, runId, userId }, priorityRankOf(run.priority));
      return { accepted: true };
    });
  }

  private async requeueRun(
    id: string,
    userId: string,
    allowed: Set<string>,
    action: 'retry' | 'resume',
  ): Promise<RunSnapshot> {
    const snapshot = await this.get(id, userId);
    if ((snapshot.run.metadata as any)?.subagentsPending) throw new BadRequestException('Subagents must settle before parent resume');
    if (!allowed.has(snapshot.run.status)) {
      throw new BadRequestException(
        `Cannot ${action} run in state '${snapshot.run.status}'`,
      );
    }

    return this.prisma.$transaction(async (transaction) => {
      if (snapshot.run.status === 'waiting_for_input') {
        const inquiry = await transaction.runStep.findFirst({
          where: { runId: id, kind: 'tool_call', status: 'started', checkpoint: { path: ['inquiry'], equals: true } },
        });
        if (inquiry) throw new BadRequestException('Answer or dismiss the pending inquiry before resuming.');
      }
      // Compare-and-set the state that was authorized by the initial read.
      // Another retry/cancellation must not enqueue from a stale snapshot.
      const run = await transaction.agentRun.update({
        where: { id, userId, status: snapshot.run.status, updatedAt: snapshot.run.updatedAt },
        data: { status: 'queued' },
      }).catch((error: unknown) => {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') {
          throw new ConflictException(`Cannot ${action} run because its state changed. Check the latest status.`);
        }
        throw error;
      });
      // The status update above locks the Run. Reject before the event or
      // delivery is written, rolling back the enqueue transition as well.
      // Query-only reconciliation happens independently of retry/resume.
      const unresolved = await transaction.runStep.findFirst({
        where: { runId: id, kind: 'tool_call', status: 'unknown' },
        select: { id: true },
      });
      if (unresolved) {
        throw new ConflictException(`Cannot ${action} run while a tool outcome is unknown. Resolve the tool outcome first.`);
      }
      if (action === 'retry' && (snapshot.run.status === 'cancelled' || snapshot.run.status === 'failed')) {
        const journal = new PrismaRuntimeEventStore(transaction);
        const history = await journal.read(id);
        if (history.length) {
          const runtime = replayRuntime(id, history);
          if (Object.values(runtime.pendingTools).some(value => value === 'prepared' || value === 'unknown')) {
            throw new ConflictException('Cannot retry while a Core tool outcome is unknown. Resolve the tool outcome first.');
          }
          if (runtime.state === 'failed' || runtime.state === 'completed') {
            // This Core stream is finalized and cannot execute another turn.
            // Returning 201 here would reserve a delivery the Worker cannot use.
            throw new ConflictException('Cannot retry a finalized Run. Start a new Run instead.');
          }
          if (runtime.state === 'cancelled') {
            if (snapshot.run.status !== 'cancelled' || !runtime.retryableAfterReconciliation) {
              throw new ConflictException('Cannot retry a finalized Run without verified successful tool receipts. Start a new Run instead.');
            }
            await journal.append(id, runtime.revision, [{
              type: 'run.retry_after_reconciliation', runId: id, at: run.updatedAt.toISOString(),
            }]);
          }
        }
      }
      const sequence = await this.nextRunSequence(transaction, id);
      const event = runEventSchema.parse({
        id: crypto.randomUUID(),
        runId: run.id,
        sequence,
        occurredAt: run.updatedAt.toISOString(),
        type: 'run.status_changed',
        status: 'queued',
      });
      await transaction.runEvent.create({
        data: {
          id: event.id,
          runId: run.id,
          sequence: event.sequence,
          type: event.type,
          payload: event as Prisma.InputJsonValue,
          occurredAt: new Date(event.occurredAt),
        },
      });
      // 幂等：同 run 已有 pending run.requested 则不重复投递
      const pending = await transaction.outboxEvent.findFirst({
        where: {
          topic: 'run.requested',
          aggregateId: run.id,
          status: 'pending',
        },
      });
      if (!pending) {
        await this.outbox.enqueueRunRequested(
          transaction,
          {
            version: 1,
            runId: run.id,
            userId,
          },
          priorityRankOf(run.priority),
        );
      }
      return runSnapshotSchema.parse({
        run: this.toContract(run),
        events: [...snapshot.events, event],
      });
    });
  }

  /**
   * 保存 Run 产物（Phase 6 6f 统一 Artifact 闭环）。
   * 归属校验后写入 ArtifactStore，并追加 run.artifact_created 事件
   * （chat 转译为 AI SDK data 事件，前端统一 ArtifactViewer 渲染）。
   */
  async saveArtifact(
    runId: string,
    userId: string,
    name: string,
    content: string,
  ) {
    await this.get(runId, userId); // 404/403 归属校验
    const record = await this.artifactStore.save(runId, name, content);
    // 追加事件（事务内 sequence 续接；事件失败不影响产物已保存）
    const snapshot = await this.get(runId, userId);
    await this.prisma.$transaction(async (transaction) => {
      const sequence = snapshot.events.at(-1)?.sequence ?? -1;
      const event = runEventSchema.parse({
        id: crypto.randomUUID(),
        runId,
        sequence: sequence + 1,
        occurredAt: new Date().toISOString(),
        type: 'artifact.created',
        artifact: {
          id: record.id,
          runId,
          kind: 'run',
          name,
          contentType: 'text/plain; charset=utf-8',
          uri: `/api/runs/${runId}/artifacts/${record.id}`,
          size: record.sizeBytes ?? undefined,
        },
      });
      await transaction.runEvent.create({
        data: {
          id: event.id,
          runId,
          sequence: event.sequence,
          type: event.type,
          payload: event as Prisma.InputJsonValue,
          occurredAt: new Date(event.occurredAt),
        },
      });
    });
    return record;
  }

  private async cancelDescendants(tx: Prisma.TransactionClient, rootId: string, userId: string, childEvidence?: CancelledSubagentEvidence[]): Promise<number> {
    const rows = await tx.$queryRaw<Array<{ id: string; status: string; metadata: Prisma.JsonValue; parentRunId: string | null }>>(Prisma.sql`
      WITH RECURSIVE tree AS (
        SELECT id FROM agent_runs WHERE id = ${rootId} AND "userId" = ${userId}
        UNION ALL
        SELECT child.id FROM agent_runs child JOIN tree ON child."parentRunId" = tree.id
          WHERE child."userId" = ${userId}
      )
      SELECT run.id, run.status, run.metadata, run."parentRunId" FROM agent_runs run JOIN tree ON run.id = tree.id
      ORDER BY run.id FOR UPDATE OF run
    `);
    const affected = rows.filter(row => row.id === rootId || !['succeeded', 'failed', 'cancelled'].includes(row.status));
    if (!affected.length) return 0;
    const ids = affected.map(row => row.id);
    await tx.agentRun.updateMany({ where: { id: { in: ids }, userId }, data: {
      status: 'cancelled', executionToken: null, executionJobId: null, executionAttempt: null,
    } });
    const cancelledApprovals = await tx.runApproval.updateMany({ where: { runId: { in: ids }, userId, status: 'pending' },
      data: { status: 'rejected', decidedBy: userId, decidedAt: new Date() } });
    await tx.outboxEvent.updateMany({ where: { aggregateId: { in: ids }, topic: { in: ['run.requested', 'tool.requested'] }, status: 'pending' },
      data: { status: 'processed', processedAt: new Date(), lockedAt: null, lockedBy: null, lastError: 'Run tree cancelled' } });
    await tx.outboxEvent.updateMany({ where: { aggregateId: { in: ids }, topic: 'device.rpc', status: 'pending' },
      data: { status: 'cancelled', lockedAt: null, lockedBy: null, lastError: 'Run tree cancelled before dispatch' } });
    const steps = await tx.runStep.findMany({ where: { runId: { in: ids }, status: 'started' }, orderBy: { seq: 'asc' } });
    const interruptedCalls = new Map<string, Set<string>>();
    for (const step of steps) {
      const journaledInquiry = step.kind === 'tool_call' && isJournaledInquiry(step.checkpoint);
      if (journaledInquiry) {
        const call = toolCallSchema.parse(step.input);
        await cancelCoreInquiry(tx, step.runId, call, step.checkpoint);
      }
      const status = step.kind === 'model_call' ? 'interrupted' : step.kind === 'subagent' || step.kind === 'approval' || journaledInquiry ? 'failed' : 'unknown';
      const completed = await tx.runStep.update({ where: { id: step.id }, data: {
        status, completedAt: new Date(), error: status === 'unknown' ? 'Run cancelled; external outcome requires reconciliation' : 'Run cancelled',
      } });
      if (step.kind === 'subagent') {
        const checkpoint = step.checkpoint as Prisma.JsonObject | null;
        const child = affected.find(row => row.id === checkpoint?.childRunId && row.parentRunId === step.runId);
        if (child) childEvidence?.push({ parentRunId: step.runId, childRunId: child.id, stepId: step.id });
      }
      if (status === 'unknown' && step.kind === 'tool_call') {
        // RunStep includes execution-only fields beyond the wire ToolCall.
        const input = step.input as { id?: unknown } | null;
        const invocationId = toolCallSchema.shape.id.safeParse(input?.id);
        if (invocationId.success) {
          const calls = interruptedCalls.get(step.runId) ?? new Set<string>();
          calls.add(invocationId.data);
          interruptedCalls.set(step.runId, calls);
        }
      }
      const event = runEventSchema.parse({ id: crypto.randomUUID(), runId: step.runId,
        sequence: await this.nextRunSequence(tx, step.runId), occurredAt: new Date().toISOString(), type: 'run.step_completed',
        step: { id: completed.id, runId: step.runId, seq: completed.seq, kind: completed.kind, status: completed.status,
          input: completed.input, output: completed.output, error: completed.error,
          ...(completed.checkpoint ? { checkpoint: completed.checkpoint } : {}),
          startedAt: completed.startedAt.toISOString(), completedAt: completed.completedAt!.toISOString() },
      });
      await tx.runEvent.create({ data: { id: event.id, runId: event.runId, sequence: event.sequence, type: event.type, payload: event as any } });
    }
    for (const [runId, calls] of interruptedCalls) {
      const journal = new PrismaRuntimeEventStore(tx);
      const history = await journal.read(runId);
      if (!history.length) continue;
      const runtime = replayRuntime(runId, history);
      const prepared = [...calls].filter(id => Object.hasOwn(runtime.pendingTools, id) && runtime.pendingTools[id] === 'prepared');
      if (!prepared.length || runtime.state !== 'executing_tools') continue;
      // The Run and its closing deliveries remain locked in this transaction.
      // Record uncertainty rather than promoting a late response to a receipt.
      // Runs cancelled before dispatch have no prepared call and keep their
      // existing explicit retry path.
      const at = new Date().toISOString();
      await journal.append(runId, runtime.revision, [
        ...prepared.map(invocationId => ({
          type: 'tool.settled' as const, runId, invocationId, outcome: 'unknown' as const, at,
        })),
        { type: 'run.transitioned', runId, from: runtime.state, to: 'cancelled', at },
      ]);
    }
    for (const row of affected) {
      if ((row.metadata as any)?.subagentsPending) await tx.agentRun.update({ where: { id: row.id }, data: {
        metadata: { ...(row.metadata as any), subagentsPending: false },
      } });
      if (row.id === rootId) continue;
      const event = runEventSchema.parse({ id: crypto.randomUUID(), runId: row.id,
        sequence: await this.nextRunSequence(tx, row.id), occurredAt: new Date().toISOString(), type: 'run.status_changed', status: 'cancelled' });
      await tx.runEvent.create({ data: { id: event.id, runId: row.id, sequence: event.sequence, type: event.type, payload: event as any } });
    }
    return cancelledApprovals.count;
  }

  async cancel(id: string, userId: string): Promise<RunSnapshot> {
    const snapshot = await this.get(id, userId);
    if (!CANCELLABLE_STATUSES.has(snapshot.run.status)) return snapshot;

    const childEvidence: CancelledSubagentEvidence[] = [];
    const count = await this.prisma.$transaction(transaction => this.cancelInTransaction(transaction, id, userId, childEvidence));
    for (const item of childEvidence) recordSubagentLifecycle('gateway', item.parentRunId, item.childRunId, item.stepId, 'cancelled');
    recordApprovalCancellation('gateway', { runId: id }, count);
    return this.get(id, userId);
  }

  async cancelInTransaction(transaction: Prisma.TransactionClient, id: string, userId: string, childEvidence?: CancelledSubagentEvidence[]): Promise<number> {
    const updated = await transaction.agentRun.updateMany({
      where: { id, userId, status: { in: [...CANCELLABLE_STATUSES] } },
      data: { status: 'cancelled' },
    });
    if (!updated.count) return 0;
    const descendants = await this.cancelDescendants(transaction, id, userId, childEvidence);
    const rootApprovals = await transaction.runApproval.updateMany({
      where: { runId: id, userId, status: 'pending' },
      data: { status: 'rejected', decidedBy: userId, decidedAt: new Date() },
    });
    await transaction.outboxEvent.updateMany({
      where: { topic: 'device.rpc', aggregateType: 'AgentRun', aggregateId: id, status: 'pending' },
      data: { status: 'cancelled', lastError: 'Run cancelled before dispatch.' },
    });
    const sequence = await this.nextRunSequence(transaction, id);
    const event = runEventSchema.parse({
      id: crypto.randomUUID(),
      runId: id,
      sequence,
      occurredAt: new Date().toISOString(),
      type: 'run.status_changed',
      status: 'cancelled',
    });
    await transaction.runEvent.create({
      data: {
        id: event.id,
        runId: id,
        sequence: event.sequence,
        type: event.type,
        payload: event as Prisma.InputJsonValue,
        occurredAt: new Date(event.occurredAt),
      },
    });
    return descendants + rootApprovals.count;
  }

  /**
   * 事件续读（SSE 投影）：返回 sequence > after 的事件。
   * after 缺省返回全部；供 GET /api/runs/:id/events 断点续读（对应设计 5.3）。
   */
  async listEvents(
    id: string,
    userId: string,
    after?: number,
  ): Promise<RunEvent[]> {
    const run = await this.prisma.agentRun.findUnique({
      where: { id },
      select: { id: true, userId: true },
    });
    if (!run) throw new NotFoundException(`Run ${id} not found`);
    if (run.userId !== userId)
      throw new ForbiddenException(`Run ${id} does not belong to current user`);

    const events = await this.prisma.runEvent.findMany({
      where: {
        runId: id,
        ...(after !== undefined ? { sequence: { gt: after } } : {}),
      },
      orderBy: { sequence: 'asc' },
    });
    return events.map(event => this.decodeRunEvent(run.id, event));
  }

  private decodeRunEvent(runId: string, event: { sequence: number; payload: Prisma.JsonValue }): RunEvent {
    // Historic approval payloads sometimes used zero regardless of their
    // stored sequence. Use the same cursor in SQL and on the wire.
    const decoded = runEventSchema.parse({ ...(event.payload as Prisma.JsonObject), sequence: event.sequence });
    if (decoded.runId !== runId) throw new Error('Run event identity mismatch');
    // Nested public entities must belong to the same Run as their envelope.
    const entity = decoded.type === 'run.step_started' || decoded.type === 'run.step_completed' ? decoded.step
      : decoded.type === 'approval.requested' ? decoded.approval
      : decoded.type === 'artifact.created' ? decoded.artifact : undefined;
    if (entity && entity.runId !== runId) throw new Error('Run event identity mismatch');
    return decoded;
  }

  async getSessionTokenUsage(sessionId: string, userId: string, modelId: string | undefined, branchUserIds: string[]) {
    const records = await this.prisma.$queryRaw<Array<{
      modelId: string | null; priceTier: string | null; userMessageId: string | null; summary: boolean; usage: Prisma.JsonValue; breakdown?: Prisma.JsonValue; at: Date;
    }>>`
      WITH runs AS (
        SELECT id, metadata, "createdAt" FROM agent_runs
        WHERE "userId" = ${userId} AND metadata->>'sessionId' = ${sessionId}
      ), calls AS (
        SELECT COALESCE(s.output->'model'->>'modelId', r.metadata->>'modelId') AS "modelId",
          s.output->'model'->>'priceTier' AS "priceTier", r.metadata->>'chatUserMessageId' AS "userMessageId",
          false AS summary, s.output->'usage' AS usage, s.output->'contextBreakdown' AS breakdown, COALESCE(s."completedAt", s."startedAt") AS at, s.id
        FROM runs r JOIN run_steps s ON s."runId" = r.id
        WHERE s.kind = 'model_call' AND s.status IN ('succeeded', 'failed', 'interrupted')
        UNION ALL
        SELECT COALESCE(metadata->'chatCompaction'->'model'->>'modelId', metadata->>'modelId'),
          metadata->'chatCompaction'->'model'->>'priceTier', metadata->>'chatUserMessageId', true,
          metadata->'chatCompaction'->'usage', NULL::jsonb, "createdAt", id
        FROM runs WHERE metadata->'chatCompaction' ? 'usage'
        UNION ALL
        SELECT COALESCE(s.checkpoint->'toolContextCompaction'->'model'->>'modelId', r.metadata->>'modelId'),
          s.checkpoint->'toolContextCompaction'->'model'->>'priceTier', r.metadata->>'chatUserMessageId', true,
          s.checkpoint->'toolContextCompaction'->'usage', NULL::jsonb, s."startedAt", s.id
        FROM runs r JOIN run_steps s ON s."runId" = r.id
        WHERE s.kind = 'model_call' AND s.checkpoint->'toolContextCompaction' ? 'usage'
      )
      SELECT "modelId", "priceTier", "userMessageId", summary, usage, breakdown, at FROM calls ORDER BY at DESC, id DESC
    `;
    const branch = new Set(branchUserIds);
    const totals = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheTrackedInputTokens: 0, unknownCalls: 0, measuredCalls: 0, estimatedCostUsd: 0, unknownCostCalls: 0 };
    let calendar = BUILTIN_PRICE_CALENDAR;
    try { calendar = priceCalendarFromConfig(parseModelRoutingConfig(process.env.OCEAN_MODEL_ROUTING)); } catch { /* malformed routing config: built-in calendar */ }
    let context: { promptTokens: number; estimatedTokens: number; contextWindow: number | null; breakdown?: { systemTokens: number; toolTokens: number; messageTokens: number } } | null = null;
    let foundCurrentCall = false;
    const valid = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
    for (const record of records) {
      const usage = record.usage && typeof record.usage === 'object' && !Array.isArray(record.usage) ? record.usage : {};
      const { inputTokens, outputTokens, cacheReadTokens } = usage;
      if (valid(inputTokens)) totals.inputTokens += inputTokens;
      if (valid(outputTokens)) totals.outputTokens += outputTokens;
      if (valid(inputTokens) && valid(cacheReadTokens) && cacheReadTokens <= inputTokens) {
        totals.cacheReadTokens += cacheReadTokens;
        totals.cacheTrackedInputTokens += inputTokens;
      }
      if (valid(inputTokens) && valid(outputTokens)) totals.measuredCalls++;
      else totals.unknownCalls++;
      // Per-call tier recorded at resolution time (call timestamp as
      // fallback for old rows) so runs crossing a peak boundary price
      // correctly. inputTokens includes cache reads; estimateCost wants
      // the uncached portion. Unknown model or missing cache split
      // counts as unknown cost, never guessed.
      const tier = record.priceTier === 'peak' || record.priceTier === 'offPeak'
        ? record.priceTier
        : priceTierAt(new Date(record.at), calendar);
      const cost = record.modelId && valid(inputTokens) && valid(outputTokens)
        && valid(cacheReadTokens) && cacheReadTokens <= inputTokens
        ? estimateCost(record.modelId, {
            cachedInputTokens: cacheReadTokens,
            inputTokens: inputTokens - cacheReadTokens,
            outputTokens,
          }, tier)
        : undefined;
      if (cost === undefined) totals.unknownCostCalls++;
      else totals.estimatedCostUsd += cost;
      // Explicit selection: context from its latest call. Auto (no
      // modelId): context from the latest non-summary call on the
      // branch, whichever model actually served it. Records arrive
      // newest first.
      if (!foundCurrentCall && !record.summary && (!modelId || record.modelId === modelId) &&
          record.userMessageId && branch.has(record.userMessageId)) {
        foundCurrentCall = true;
        if (valid(inputTokens)) {
          const contextWindow = record.modelId && ['deepseek-flash', 'deepseek-v4-flash', 'deepseek-v4-pro'].includes(record.modelId) ? 1_000_000 : null;
          context = { promptTokens: inputTokens, estimatedTokens: inputTokens + (valid(outputTokens) ? outputTokens : 0), contextWindow };
          const breakdown = record.breakdown;
          if (breakdown && typeof breakdown === 'object' && !Array.isArray(breakdown)) {
            const { systemTokens, toolTokens, messageTokens } = breakdown;
            if (valid(systemTokens) && valid(toolTokens) && valid(messageTokens)) {
              context.breakdown = { systemTokens, toolTokens, messageTokens };
            }
          }
        }
      }
    }
    return { context, totals };
  }

  /** 步骤详情（RunStep 落库后供前端/CLI 展示与恢复定位）。 */
  async listSteps(id: string, userId: string): Promise<unknown[]> {
    const run = await this.prisma.agentRun.findUnique({
      where: { id },
      select: { id: true, userId: true },
    });
    if (!run) throw new NotFoundException(`Run ${id} not found`);
    if (run.userId !== userId)
      throw new ForbiddenException(`Run ${id} does not belong to current user`);

    const steps = await this.prisma.runStep.findMany({
      where: { runId: id },
      orderBy: { seq: 'asc' },
    });
    return steps.map((step) => {
      if (step.kind !== 'model_call') return step;
      const { checkpoint, output } = step;
      if (checkpoint && typeof checkpoint === 'object' && !Array.isArray(checkpoint) &&
          Object.hasOwn(checkpoint, 'toolContextCompaction')) {
        const { toolContextCompaction: _internal, ...publicCheckpoint } = checkpoint;
        step = { ...step, checkpoint: Object.keys(publicCheckpoint).length ? publicCheckpoint : null };
      }
      if (!output || typeof output !== 'object' || Array.isArray(output)) return step;
      const { reasoning: _reasoning, ...publicOutput } = output;
      return { ...step, output: publicOutput };
    });
  }

  /** 轻量状态查询：SSE 订阅端用于判断终态后关闭连接。 */
  async getStatus(id: string, userId: string): Promise<string> {
    const run = await this.prisma.agentRun.findUnique({
      where: { id },
      select: { id: true, userId: true, status: true },
    });
    if (!run) throw new NotFoundException(`Run ${id} not found`);
    if (run.userId !== userId)
      throw new ForbiddenException(`Run ${id} does not belong to current user`);
    return run.status;
  }

  /** A9: server-derived todo projection for one Run (null = no declaration). */
  async getTodo(id: string, userId: string): Promise<ServerTodo | null> {
    const run = await this.prisma.agentRun.findUnique({
      where: { id }, select: { id: true, userId: true, status: true, metadata: true },
    });
    if (!run) throw new NotFoundException(`Run ${id} not found`);
    if (run.userId !== userId)
      throw new ForbiddenException(`Run ${id} does not belong to current user`);
    return this.loadTodo(this.prisma, run);
  }

  /**
   * A9: todo for a chat session = the session's latest top-level Run. A new
   * turn creates a new Run without a declaration, which clears the previous
   * turn's todo instead of leaking it across turns.
   */
  async getSessionTodo(sessionId: string, userId: string): Promise<ServerTodo | null> {
    await this.requireOwnedSession(sessionId, userId);
    const run = await this.latestSessionRun(this.prisma, sessionId, userId);
    return run ? this.loadTodo(this.prisma, run) : null;
  }

  /** Confirm a pending_confirmation step (manual/test-inconclusive). */
  async confirmTodoStep(id: string, userId: string, stepId: string): Promise<ServerTodo> {
    return this.prisma.$transaction(async tx => {
      const run = await tx.agentRun.findFirst({
        where: { id, userId }, select: { id: true, status: true, metadata: true },
      });
      if (!run) throw new NotFoundException(`Run ${id} not found`);
      const derived = await this.deriveTodo(tx, run);
      if (!derived) throw new NotFoundException('This Run has no todo declaration');
      const step = derived.snapshot.steps.find(s => s.id === stepId);
      if (!step) throw new NotFoundException(`Todo step ${stepId} not found`);
      if (derived.stored.confirmedStepIds.includes(stepId)) {
        return this.toServerTodo(run, derived.snapshot);
      }
      if (step.status !== 'pending_confirmation') {
        throw new ConflictException(`Todo step ${stepId} is not awaiting confirmation`);
      }
      const metadata = (run.metadata && typeof run.metadata === 'object' && !Array.isArray(run.metadata)
        ? run.metadata : {}) as Prisma.JsonObject;
      const stored = { ...derived.stored,
        confirmedStepIds: [...derived.stored.confirmedStepIds, stepId] };
      const changed = await tx.agentRun.updateMany({
        where: { id, userId,
          metadata: run.metadata === null
            ? { equals: Prisma.DbNull }
            : { equals: run.metadata as Prisma.InputJsonValue } },
        data: { metadata: { ...metadata,
          [TODO_METADATA_KEY]: stored as unknown as Prisma.InputJsonValue } },
      });
      if (changed.count !== 1) throw new ConflictException('Todo changed concurrently; retry');
      const next = await this.deriveTodo(tx, { ...run,
        metadata: { ...metadata, [TODO_METADATA_KEY]: stored } as Prisma.JsonValue });
      return this.toServerTodo(run, next!.snapshot);
    });
  }

  async confirmSessionTodoStep(sessionId: string, userId: string, stepId: string): Promise<ServerTodo> {
    await this.requireOwnedSession(sessionId, userId);
    const run = await this.latestSessionRun(this.prisma, sessionId, userId);
    if (!run) throw new NotFoundException('This session has no todo declaration');
    return this.confirmTodoStep(run.id, userId, stepId);
  }

  /**
   * A9 measurement reporting. When the session has a server todo, the record
   * is computed here from the derived snapshot (client counts are never
   * trusted) and stored once per closed snapshot in the audit log. Local
   * (Desktop) sessions have no server Run todo, so their validated client
   * record is stored as reported. Replaces the localStorage-only log.
   */
  async recordTodoMeasurement(
    sessionId: string, userId: string, clientRecord?: TodoMeasurementRecord,
  ): Promise<{ recorded: boolean; measurement: TodoMeasurementRecord }> {
    const session = await this.requireOwnedSession(sessionId, userId);
    const run = await this.latestSessionRun(this.prisma, sessionId, userId);
    const serverTodo = run ? await this.loadTodo(this.prisma, run) : null;
    let measurement: TodoMeasurementRecord;
    let fingerprint: string;
    let runId: string | null = null;
    let source: 'server' | 'client-local';
    if (serverTodo && run) {
      if (!serverTodo.snapshot.closed) {
        throw new ConflictException('Todo snapshot is not closed yet');
      }
      measurement = todoMeasurement(serverTodo.snapshot, Date.now());
      fingerprint = todoMeasurementFingerprint(run.id, serverTodo.snapshot);
      runId = run.id;
      source = 'server';
    } else if (clientRecord) {
      measurement = clientRecord;
      fingerprint = ['local', sessionId, measurement.source, measurement.revision,
        ...measurement.steps.map(s => `${s.id}:${s.status}:${s.evidenceEventId ?? ''}`)].join('|');
      source = 'client-local';
    } else {
      throw new BadRequestException('A measurement record is required for local sessions');
    }
    const existing = await this.prisma.auditLog.findFirst({
      where: { actorUserId: userId, action: TODO_MEASUREMENT_ACTION,
        inputJson: { path: ['fingerprint'], equals: fingerprint } },
      select: { id: true },
    });
    if (existing) return { recorded: false, measurement };
    await this.prisma.auditLog.create({
      data: { actorUserId: userId, action: TODO_MEASUREMENT_ACTION,
        spaceId: session.spaceId, sessionId, runId,
        inputJson: { fingerprint, source, measurement } as unknown as Prisma.InputJsonValue },
    });
    return { recorded: true, measurement };
  }

  private async requireOwnedSession(sessionId: string, userId: string) {
    const session = await this.prisma.session.findFirst({
      where: { id: sessionId, userId }, select: { id: true, spaceId: true },
    });
    if (!session) throw new NotFoundException(`Session ${sessionId} not found`);
    return session;
  }

  private latestSessionRun(
    db: Pick<PrismaClient, 'agentRun'>, sessionId: string, userId: string,
  ) {
    return db.agentRun.findFirst({
      where: { userId, parentRunId: null,
        metadata: { path: ['sessionId'], equals: sessionId } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { id: true, status: true, metadata: true },
    });
  }

  private async deriveTodo(
    db: Pick<PrismaClient, 'runStep' | 'runApproval'>,
    run: { id: string; status: string; metadata: unknown },
  ) {
    const [steps, approvals] = await Promise.all([
      db.runStep.findMany({
        where: { runId: run.id, kind: 'tool_call' }, orderBy: { seq: 'asc' },
        select: { seq: true, kind: true, status: true, input: true, output: true, completedAt: true },
      }),
      db.runApproval.findMany({
        where: { runId: run.id, status: 'approved' },
        select: { id: true, status: true, decidedAt: true },
      }),
    ]);
    return deriveTodoSnapshot(run.metadata, steps, run.status, approvals);
  }

  private async loadTodo(
    db: Pick<PrismaClient, 'runStep' | 'runApproval'>,
    run: { id: string; status: string; metadata: unknown },
  ): Promise<ServerTodo | null> {
    const derived = await this.deriveTodo(db, run);
    return derived ? this.toServerTodo(run, derived.snapshot) : null;
  }

  private toServerTodo(
    run: { id: string; status: string; metadata: unknown },
    snapshot: ServerTodo['snapshot'],
  ): ServerTodo {
    const metadata = run.metadata && typeof run.metadata === 'object' && !Array.isArray(run.metadata)
      ? run.metadata as Record<string, unknown> : {};
    return {
      runId: run.id,
      sessionId: typeof metadata.sessionId === 'string' ? metadata.sessionId : null,
      runStatus: run.status,
      snapshot,
    };
  }

  private async appendApprovalEvent(
    tx: Prisma.TransactionClient, runId: string, now: Date,
    details: Pick<Extract<RunEvent, { type: 'run.status_changed' }>, 'type' | 'status'> |
      Pick<Extract<RunEvent, { type: 'run.step_completed' }>, 'type' | 'step'>,
  ): Promise<void> {
    const event = runEventSchema.parse({
      ...details, runId, id: crypto.randomUUID(),
      sequence: await this.nextRunSequence(tx, runId), occurredAt: now.toISOString(),
    });
    await tx.runEvent.create({ data: {
      id: event.id, runId, sequence: event.sequence, type: event.type,
      payload: event as Prisma.InputJsonValue, occurredAt: now,
    } });
  }

  /** 事件序列：取当前最大 sequence + 1（事务内调用，保证单调且不冲突）。 */
  private async nextRunSequence(
    tx: Prisma.TransactionClient,
    runId: string,
  ): Promise<number> {
    const last = await tx.runEvent.findFirst({
      where: { runId },
      orderBy: { sequence: 'desc' },
    });
    return last ? last.sequence + 1 : 0;
  }

  /**
   * 提交一次工具调用请求（Phase 4 第 4 项：幂等工具调用）。   * 校验 Run 归属后写入 outbox `tool.requested`，由 Worker 的 ToolExecutor
   * 幂等执行：相同 `toolCall.idempotencyKey` 不产生二次外部写操作。
   */
  async createToolCall(
    id: string,
    userId: string,
    toolCall: ToolCall,
  ): Promise<{ accepted: boolean; runId: string; toolCallId: string }> {
    const run = await this.prisma.agentRun.findUnique({
      where: { id },
      select: { id: true, userId: true, priority: true },
    });
    if (!run) throw new NotFoundException(`Run ${id} not found`);
    if (run.userId !== userId)
      throw new ForbiddenException(`Run ${id} does not belong to current user`);

    const message = toolRequestedMessageSchema.parse({
      version: 1,
      runId: id,
      userId,
      toolCall: toolCallSchema.parse(toolCall),
    });
    await this.prisma.$transaction(async (transaction) => {
      await this.outbox.enqueueToolRequested(
        transaction,
        message,
        priorityRankOf(run.priority),
      );
    });

    return { accepted: true, runId: id, toolCallId: toolCall.id };
  }

  async expirePendingRunApproval(runId: string, approvalId: string, userId: string): Promise<boolean> {
    const expired = await this.prisma.$transaction(async tx => {
      if (!await this.lockWaitingApprovalRun(tx, runId, userId)) return false;
      return this.expireLockedRunApproval(tx, runId, approvalId, userId, new Date());
    });
    if (expired) {
      recordApprovalLifecycle('gateway', { runId }, 'expired', approvalId, expired.startedAt, expired.decidedAt);
      recordApprovalCancellation('gateway', { runId }, expired.cancelledCount);
      for (const item of expired.childEvidence) recordSubagentLifecycle('gateway', item.parentRunId, item.childRunId, item.stepId, 'cancelled');
    }
    return !!expired;
  }

  private async lockWaitingApprovalRun(tx: Prisma.TransactionClient, runId: string, userId: string): Promise<boolean> {
    // Acquire the same Run row lock as tool dispatch and cancellation
    // before a decision or the sweep compares the deadline.
    const run = await tx.agentRun.updateMany({
      where: { id: runId, userId, status: 'waiting_for_approval' },
      data: { status: 'waiting_for_approval' },
    });
    return run.count === 1;
  }

  private async expireLockedRunApproval(
    tx: Prisma.TransactionClient, runId: string, approvalId: string, userId: string, now: Date,
  ): Promise<false | { startedAt?: Date; decidedAt: Date; cancelledCount: number; childEvidence: CancelledSubagentEvidence[] }> {
    const expiry = await tx.runApproval.updateMany({
      where: { id: approvalId, runId, userId, source: 'run', status: 'pending', expiresAt: { lte: now } },
      data: { status: 'expired', decidedAt: now },
    });
    if (!expiry.count) return false;

    const step = await tx.runStep.findUnique({ where: { id: approvalId } });
    if (step?.runId === runId && step.kind === 'approval' && step.status === 'started') {
      await tx.runStep.update({ where: { id: approvalId }, data: {
        status: 'interrupted', completedAt: now, checkpoint: { approval: 'expired', decidedAt: now.toISOString() },
      } });
      await this.appendApprovalEvent(tx, runId, now, {
        type: 'run.step_completed',
        step: { id: approvalId, runId, seq: step.seq, kind: 'approval', status: 'interrupted',
          input: step.input, output: { decision: 'expired' }, startedAt: step.startedAt.toISOString(),
          completedAt: now.toISOString() },
      });
    }
    const journal = new PrismaRuntimeEventStore(tx);
    const history = await journal.read(runId);
    if (history.length) {
      const snapshot = replayRuntime(runId, history);
      if (!['completed', 'failed', 'cancelled'].includes(snapshot.state)) {
        // Retire the Run, not the proposed/unknown tool evidence. In
        // particular expiry does not prepare, settle, or retry an effect.
        await journal.append(runId, snapshot.revision, [
          { type: 'run.transitioned', runId, from: snapshot.state, to: 'cancelled', at: now.toISOString() },
        ]);
      }
    }
    const childEvidence: CancelledSubagentEvidence[] = [];
    const cancelledCount = await this.cancelInTransaction(tx, runId, userId, childEvidence);
    return { cancelledCount, childEvidence, startedAt: step?.runId === runId && step.kind === 'approval' ? step.startedAt : undefined, decidedAt: now };
  }

  /**
   * 审批决策（Phase 4 第 5 项：审批/交互续跑）。
   * - approved：审批记录置 approved、approval 步骤 completed，Run → queued，
   *   重新投递 `tool.requested`（同一 toolCall，含 idempotencyKey）→ Worker
   *   从检查点续跑执行工具（幂等键保证不重做已完成的外部写）。
   * - rejected：审批记录置 rejected、Run → cancelled 终态，不投递。
   * 已决策（非 pending）的重复决策幂等返回当前快照。
   */
  async decideApproval(
    runId: string,
    approvalId: string,
    userId: string,
    decision: 'approved' | 'rejected',
    scope: 'once' | 'auto' | 'session' | 'persistent' = 'once',
    updatedInput?: Record<string, unknown>,
    continueOnDeny = false,
    feedback?: string,
  ): Promise<RunSnapshot> {
    const note = feedback?.trim() ? feedback.trim().slice(0, 2000) : undefined;
    if (feedback !== undefined && !note)
      throw new BadRequestException('Approval feedback must not be empty.');
    // A note on approval is kept in the approval record; on rejection it
    // is the reason delivered to the model.
    const denyFeedback = decision === 'rejected' ? note : undefined;
    if (note && updatedInput !== undefined)
      throw new BadRequestException('Approval feedback cannot accompany replacement input.');
    if (denyFeedback && scope !== 'once')
      throw new BadRequestException('Approval feedback requires a rejected one-time decision.');
    if (scope !== 'once' && scope !== 'auto' && scope !== 'session' && scope !== 'persistent') throw new BadRequestException('Invalid approval scope');
    if ((scope === 'persistent' || scope === 'auto') && decision !== 'approved')
      throw new BadRequestException('This approval scope requires an approved decision');
    const run = await this.prisma.agentRun.findUnique({
      where: { id: runId },
      select: { id: true, userId: true, priority: true, status: true, metadata: true, spaceId: true },
    });
    if (!run) throw new NotFoundException(`Run ${runId} not found`);
    if (run.userId !== userId)
      throw new ForbiddenException(
        `Run ${runId} does not belong to current user`,
      );

    const approval = await this.prisma.runApproval.findUnique({
      where: { id: approvalId },
    });
    if (!approval || approval.runId !== runId)
      throw new NotFoundException(
        `Approval ${approvalId} not found for run ${runId}`,
      );
    if (approval.status !== 'pending') {
      return this.get(runId, userId); // 幂等：已决策
    }
    const metadata = run.metadata as Prisma.JsonObject | null;
    const activation = approval.toolName === SKILL_ACTIVATION_APPROVAL ? selectedSkillActivationRequest(metadata, runId) : undefined;
    if (approval.toolName === SKILL_ACTIVATION_APPROVAL && (!activation || activation.approvalId !== approvalId || scope !== 'once' || updatedInput !== undefined || continueOnDeny || denyFeedback))
      throw new BadRequestException('Invalid Skill activation approval.');
    const oneTimeSDKDecision = scope === 'once' && metadata?.sdkApproval === true && metadata?.nonInteractive === true;
    if (continueOnDeny && (decision !== 'rejected' || !oneTimeSDKDecision || updatedInput !== undefined)) {
      throw new BadRequestException('Continuing after denial requires a rejected one-time SDK decision.');
    }
    if (updatedInput !== undefined) {
      if (decision !== 'approved' || !oneTimeSDKDecision) {
        throw new BadRequestException('Replacement input requires an approved one-time SDK decision.');
      }
    }
    if (scope === 'session' && !approval.sessionId) {
      throw new BadRequestException('Session approval requires a session-scoped request');
    }
    // Life-scene forced confirmation (docs/specs/olo-device.md) authorizes the
    // current call only: no auto switch, session grant or rule.
    if (isLifeForcedConfirmationRuleId(approval.policyRuleId) && scope !== 'once') {
      throw new BadRequestException(
        'Payment and message actions in the life scene require one-time confirmation.');
    }
    const policySnapshot = await this.permissions.ensureUserPolicy(userId);
    if (scope === 'persistent' && policySnapshot.allowManagedPermissionRulesOnly) {
      throw new ForbiddenException(
        'Persistent approval is disabled: managed settings allow only administrator permission rules (allowManagedPermissionRulesOnly).');
    }
    if (scope === 'persistent' && !this.audit) {
      throw new BadRequestException('Persistent approval audit is unavailable.');
    }
    if (run.status !== 'waiting_for_approval') return this.get(runId, userId);
    // A8: rejected + feedback resumes like the Desktop-local explicit
    // denial — the Worker settles the call as a tool error carrying the
    // feedback to the model. Rejected without feedback still cancels.
    const resumeTool = decision === 'approved' || continueOnDeny || !!denyFeedback;
    let committed: { state: 'approved' | 'rejected' | 'expired'; start: Date; end: Date; cancelledCount?: number; childEvidence?: CancelledSubagentEvidence[] } | undefined;
    await this.prisma.$transaction(async (transaction) => {
      if (!await this.lockWaitingApprovalRun(transaction, runId, userId)) return;
      const current = await transaction.runApproval.findUnique({ where: { id: approvalId } });
      if (!current || current.runId !== runId || current.status !== 'pending') return;
      const now = new Date();
      if (current.expiresAt && current.expiresAt <= now) {
        const expired = await this.expireLockedRunApproval(transaction, runId, approvalId, userId, now);
        if (expired) committed = { state: 'expired', start: current.createdAt, end: now, cancelledCount: expired.cancelledCount, childEvidence: expired.childEvidence };
        return;
      }
      if (activation) {
        if (current.userId !== userId || current.source !== 'run' || current.toolCallId !== activation.toolCall.id ||
            current.toolName !== activation.toolCall.name || current.policyVersion !== activation.version ||
            current.argsHash !== activation.argsHash || canonicalPermissionInput(current.args) !== canonicalPermissionInput(activation.toolCall.input))
          throw new BadRequestException('Skill activation binding changed.');
        if (decision === 'approved') {
          try { validateSkillActivationPolicy(metadata, slug => this.permissions.evaluateToolDecision(userId, 'activate_skill', { skill_name: slug }, undefined, runInteractionMode(metadata))); }
          catch { throw new BadRequestException('Skill activation policy changed; start a new Run.'); }
        }
      }
      const transitioned = await transaction.agentRun.updateMany({
        where: { id: runId, userId, status: 'waiting_for_approval' },
        data: { status: resumeTool ? 'queued' : 'cancelled' },
      });
      if (!transitioned.count) return;
      const stepRow = await transaction.runStep.findUnique({
        where: { id: approvalId },
      });
      if (!stepRow) {
        throw new Error(`Approval step ${approvalId} not found`);
      }

      const claimed = await transaction.runApproval.updateMany({
        where: { id: approvalId, runId, userId, status: 'pending' },
        data: { status: decision, scope, decidedBy: userId, decidedAt: now,
          ...(note ? { feedback: note } : {}) },
      });
      if (!claimed.count) throw new Error('Approval changed during decision.');

      // Cloud "always allow": append a precise allow rule for this exact
      // operation (A8: readable specifier or argsHash, never the whole
      // tool name) to the approver's own user layer, deduplicated,
      // audited in this transaction.
      if (scope === 'persistent') {
        await this.appendPersistentAllowRule(transaction, userId, current.toolName, current.args, {
          spaceId: run.spaceId, runId, approvalId,
        });
      }
      if (scope === 'auto') {
        // Approve and switch this session to the auto tier: the Run's
        // frozen mode and the session row move together so the current
        // call and later turns share one tier.
        const freshRun = await transaction.agentRun.findUnique({
          where: { id: runId }, select: { metadata: true },
        });
        const freshMetadata = (freshRun?.metadata ?? {}) as Prisma.JsonObject;
        await transaction.agentRun.update({
          where: { id: runId },
          data: { metadata: { ...freshMetadata, interactionMode: 'auto', interactionModeSource: 'approval' } as Prisma.InputJsonObject },
        });
        const sessionId = typeof freshMetadata.sessionId === 'string' && freshMetadata.sessionId
          ? freshMetadata.sessionId : current.sessionId;
        if (sessionId) {
          await transaction.session.updateMany({
            where: { id: sessionId, userId },
            data: { permissionMode: 'auto' },
          });
        }
      }

      // approval 步骤收尾（step id = approval id）+ checkpoint（resume 数据基础）
      const stepStatus = decision === 'approved' ? 'succeeded' : 'failed';
      await transaction.runStep.update({
        where: { id: approvalId },
        data: {
          status: stepStatus,
          completedAt: now,
          checkpoint: {
            approval: decision,
            scope,
            ...((continueOnDeny || denyFeedback) && { continueOnDeny: true }),
            ...(note ? { feedback: note } : {}),
            ...(updatedInput !== undefined && { updatedInput: updatedInput as Prisma.InputJsonObject }),
            policyVersion: approval.policyVersion ?? null,
            ruleId: approval.policyRuleId ?? null,
            decidedAt: now.toISOString(),
            seq: stepRow.seq,
          },
        },
      });
      await this.appendApprovalEvent(transaction, runId, now, {
        type: 'run.step_completed',
        step: {
          id: approvalId, runId, seq: stepRow.seq, kind: 'approval', status: stepStatus,
          input: stepRow.input, output: { decision, ...(denyFeedback ? { feedback: denyFeedback } : {}) },
          startedAt: stepRow.startedAt.toISOString(), completedAt: now.toISOString(),
        },
      });

      if (resumeTool) {
        // 续跑：Run → queued + 重新投递 tool.requested（同一 toolCall，含 idempotencyKey）
        const toolCall = stepRow.input as ToolCall | null;
        if (!toolCall) {
          throw new Error(
            `Approval ${approvalId} has no toolCall input to resume`,
          );
        }
        await this.appendApprovalEvent(transaction, runId, now, { type: 'run.status_changed', status: 'queued' });
        if (activation) await this.outbox.enqueueRunRequested(transaction, { version: 1, runId, userId }, priorityRankOf(run.priority));
        else await this.outbox.enqueueToolRequested(transaction, { version: 1, runId, userId, toolCall: toolCallSchema.parse(toolCall) }, priorityRankOf(run.priority));
      } else {
        await this.appendApprovalEvent(transaction, runId, now, { type: 'run.status_changed', status: 'cancelled' });
      }
      committed = { state: decision, start: current.createdAt, end: now };
    });
    if (committed && scope === 'persistent') this.permissions.invalidateCache(userId);
    // Issue 6: approving the action the paused Auto classifier popped
    // resumes Auto for the session. The breaker row is keyed by the
    // Run's session id (the Worker's sessionKey), falling back to the
    // approval's session id, then the run id. Resume is a no-op when
    // not paused and never fails the approval (store logs + stays
    // paused on error).
    if (committed?.state === 'approved'
      && approval.policyRuleId === 'auto:classifier-paused') {
      const sessionKey = typeof metadata?.sessionId === 'string' && metadata.sessionId
        ? metadata.sessionId
        : approval.sessionId ?? runId;
      await this.permissions.resumeClassifierBreaker(userId, sessionKey);
    }
    if (committed) {
      recordApprovalLifecycle('gateway', { runId }, committed.state, approvalId, committed.start, committed.end);
      recordApprovalCancellation('gateway', { runId }, committed.cancelledCount ?? 0);
      for (const item of committed.childEvidence ?? []) recordSubagentLifecycle('gateway', item.parentRunId, item.childRunId, item.stepId, 'cancelled');
    }

    return this.get(runId, userId);
  }

  /**
   * Append {action:'allow', pattern:<precise operation>} to the approver's
   * own UserPermissionSettings row (deduplicated against rules[] and the
   * allow shorthand), bumping version and writing the audit record in the
   * caller's transaction. Returns whether a rule was actually added.
   * Fails closed when no precise pattern can be expressed.
   */
  private async appendPersistentAllowRule(
    tx: Prisma.TransactionClient,
    userId: string,
    toolName: string,
    args: unknown,
    context: { spaceId: string; runId: string; approvalId: string },
  ): Promise<boolean> {
    const pattern = preciseAllowRulePattern(toolName, args);
    if (!pattern) throw new BadRequestException('This operation cannot be expressed as a precise allow rule; approve once instead.');
    const row = await tx.userPermissionSettings.findUnique({ where: { userId } });
    const current = row && row.settings && typeof row.settings === 'object' && !Array.isArray(row.settings)
      ? row.settings as Record<string, unknown>
      : {};
    const rules = Array.isArray(current.rules) ? current.rules as Array<Record<string, unknown>> : [];
    const allowShorthand = Array.isArray(current.allow) ? current.allow as unknown[] : [];
    const nestedAllow = current.permissions && typeof current.permissions === 'object'
      && Array.isArray((current.permissions as Record<string, unknown>).allow)
      ? (current.permissions as Record<string, unknown>).allow as unknown[]
      : [];
    const alreadyAllowed = rules.some(rule => rule?.action === 'allow' && rule?.pattern === pattern)
      || allowShorthand.includes(pattern) || nestedAllow.includes(pattern);
    if (alreadyAllowed) return false;
    const merged: Record<string, unknown> = { ...current, rules: [...rules, { action: 'allow', pattern }] };
    if (!isPermissionSettings(merged)) {
      throw new BadRequestException('Stored permission settings are invalid; repair them before persistent approval.');
    }
    const nextVersion = (row?.version ?? 0) + 1;
    if (row) {
      const updated = await tx.userPermissionSettings.updateMany({
        where: { userId, version: row.version },
        data: { settings: merged as Prisma.InputJsonObject, version: nextVersion },
      });
      if (updated.count !== 1) throw new ConflictException('Permission settings changed; retry the approval.');
    } else {
      try {
        await tx.userPermissionSettings.create({
          data: { userId, settings: merged as Prisma.InputJsonObject, version: nextVersion },
        });
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
          throw new ConflictException('Permission settings changed; retry the approval.');
        }
        throw error;
      }
    }
    await this.audit!.record({
      actorUserId: userId,
      action: 'permission.rule_added',
      spaceId: context.spaceId,
      runId: context.runId,
      toolName,
      inputJson: {
        action: 'allow', pattern, source: 'persistent-approval',
        approvalId: context.approvalId, version: nextVersion,
      },
    }, tx);
    return true;
  }

  private toContract(run: {
    id: string;
    userId: string;
    spaceId: string;
    spaceType: string;
    input: string;
    status: string;
    priority: string;
    idempotencyKey: string | null;
    metadata: Prisma.JsonValue;
    createdAt: Date;
    updatedAt: Date;
  }): AgentRun {
    return agentRunSchema.parse({
      id: run.id,
      userId: run.userId,
      space: { id: run.spaceId, type: run.spaceType },
      input: run.input,
      status: run.status,
      priority: run.priority,
      idempotencyKey: run.idempotencyKey ?? null,
      metadata: run.metadata ?? null,
      createdAt: run.createdAt.toISOString(),
      updatedAt: run.updatedAt.toISOString(),
    });
  }

  /**
   * 外部审批（CLI 本地执行）：无 Run 的审批请求，Web 对话窗口轮询展示、CLI 轮询结果。
   */
  async createExternalApproval(
    userId: string,
    input: { toolName: string; args: Record<string, unknown>; sessionId?: string; policyVersion?: string },
  ) {
    if (typeof input.toolName !== 'string' || !input.toolName || input.toolName.length > 512
      || !input.args || typeof input.args !== 'object' || Array.isArray(input.args)
      || (input.sessionId !== undefined && (typeof input.sessionId !== 'string' || !input.sessionId || input.sessionId.length > 200))
      || (input.policyVersion !== undefined && (typeof input.policyVersion !== 'string' || !input.policyVersion || input.policyVersion.length > 256))) {
      throw new BadRequestException('Invalid external approval binding');
    }
    const argsHash = createHash('sha256').update(canonicalPermissionInput(input.args)).digest('hex');
    const created = await this.prisma.runApproval.create({
      data: {
        userId,
        toolName: input.toolName,
        args: input.args as Prisma.InputJsonValue,
        sessionId: input.sessionId ?? null,
        source: 'cli',
        policyVersion: input.policyVersion ?? null,
        scope: 'once',
        argsHash,
        expiresAt: new Date(Date.now() + EXTERNAL_APPROVAL_TTL_MS),
      },
    });
    recordApprovalLifecycle('gateway', undefined, 'requested', created.id);
    return created;
  }

  /** Exact-argument session grant lookup used by the CLI before creating an approval. */
  async lookupSessionGrant(
    userId: string,
    input: { sessionId: string; toolName: string; args: Record<string, unknown>; policyVersion?: string },
  ) {
    if (typeof input.sessionId !== 'string' || !input.sessionId
      || typeof input.toolName !== 'string' || !input.toolName) {
      throw new BadRequestException('sessionId and toolName are required');
    }
    if (typeof input.policyVersion !== 'string' || !input.policyVersion) return { granted: false };
    const argsHash = createHash('sha256').update(canonicalPermissionInput(input.args ?? {})).digest('hex');
    const grant = await this.prisma.runApproval.findFirst({
      where: {
        userId,
        sessionId: input.sessionId,
        toolName: input.toolName,
        argsHash,
        scope: 'session',
        policyVersion: input.policyVersion,
        status: 'approved',
        expiresAt: { gt: new Date() },
      },
      orderBy: { createdAt: 'desc' },
    });
    return { granted: !!grant };
  }

  /** 当前用户的待审批列表（Web 对话窗口审批面板轮询）。 */
  async listPendingApprovals(userId: string) {
    return this.prisma.runApproval.findMany({
      where: { userId, status: 'pending' },
      orderBy: { createdAt: 'desc' },
      take: 20,
    });
  }

  /** 单条审批状态（CLI 轮询；无 Run 外部审批）。 */
  async getExternalApproval(approvalId: string, userId: string) {
    const approval = await this.prisma.runApproval.findUnique({
      where: { id: approvalId },
    });
    if (!approval || approval.userId !== userId) {
      throw new NotFoundException(`Approval ${approvalId} not found`);
    }
    return approval;
  }

  /**
   * 外部审批决策（无 Run）：仅标记状态，CLI 轮询到结果后继续/拒绝本地执行。
   * 已决策幂等；超时自动 expired。
   */
  async decideExternalApproval(
    approvalId: string,
    userId: string,
    decision: 'approved' | 'rejected',
    scope: 'once' | 'session' = 'once',
    feedback?: string,
  ) {
    if (scope !== 'once' && scope !== 'session') throw new BadRequestException('Invalid approval scope');
    const note = feedback?.trim() ? feedback.trim().slice(0, 2000) : undefined;
    if (feedback !== undefined && !note)
      throw new BadRequestException('Approval feedback must not be empty.');
    const denyFeedback = decision === 'rejected' ? note : undefined;
    if (denyFeedback && scope !== 'once')
      throw new BadRequestException('Approval feedback requires a rejected one-time decision.');
    const approval = await this.prisma.runApproval.findUnique({
      where: { id: approvalId },
    });
    if (!approval || approval.userId !== userId) {
      throw new NotFoundException(`Approval ${approvalId} not found`);
    }
    if (approval.runId) {
      await this.decideApproval(approval.runId, approvalId, userId, decision, scope, undefined, false, note);
      return this.getExternalApproval(approvalId, userId);
    }
    if (scope === 'session' && approval.policyVersion?.startsWith('skill-cli-v1:'))
      throw new BadRequestException('Skill-scoped approvals cannot create a session grant.');
    if (scope === 'session' && !approval.sessionId) {
      throw new BadRequestException('Session approval requires a session-scoped request');
    }
    if (approval.status !== 'pending') return approval;
    if (approval.expiresAt && approval.expiresAt.getTime() < Date.now()) {
      const now = new Date();
      const expired = await this.prisma.runApproval.updateMany({
        where: { id: approvalId, userId, runId: null, status: 'pending' },
        data: { status: 'expired', decidedAt: now },
      });
      if (expired.count) recordApprovalLifecycle('gateway', undefined, 'expired', approvalId, approval.createdAt, now);
      return this.getExternalApproval(approvalId, userId);
    }
    const now = new Date();
    const changed = await this.prisma.runApproval.updateMany({
      where: { id: approvalId, userId, runId: null, status: 'pending' },
      data: {
        status: decision === 'approved' ? 'approved' : 'rejected',
        scope,
        decidedBy: userId,
        decidedAt: now,
        ...(note ? { feedback: note } : {}),
      },
    });
    if (changed.count) recordApprovalLifecycle('gateway', undefined, decision === 'approved' ? 'approved' : 'rejected', approvalId, approval.createdAt, now);
    return this.getExternalApproval(approvalId, userId);
  }
}

const EXTERNAL_APPROVAL_TTL_MS = 24 * 60 * 60 * 1000;

/** priority 字符串 → outbox priorityRank（0=critical 最先取件，2=background 最后）。 */
function priorityRankOf(priority: string): number {
  if (priority === 'critical') return 0;
  if (priority === 'background') return 2;
  return 1;
}

export type CancelledSubagentEvidence = { parentRunId: string; childRunId: string; stepId: string };
