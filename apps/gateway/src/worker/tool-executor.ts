import { isLifeConservativeRun, runInteractionMode } from './run-permission';
import {
  lifeConfirmationCategory,
  lifeForcedConfirmationRuleId,
} from '../olo/olo-life-policy';
import { memoryDomainForRun } from '../life/memory-policy';
import { intersectGatewayToolNames, planningToolScope } from '../config/gateway-product-profile';
import { assertSelectedSkillBindings, selectedSkillCommandScopes, assertSelectedSkillActivationApproved } from '../run/selected-run-skills';
import { skillRequiresToolApproval, skillPermissionContextDigest, skillApprovalPolicyVersion, skillCommandAllows, skillScopesAllowTool, skillActivationAuthorizesCommand } from '@ocean/core';
import { REGISTRY_SKILL_TOOL, activeRegistrySkills, findRegistrySkill, registrySkillInput, validateRegistryActivation, assertSubagentSkillPreloads } from '../run/registry-skill-activation';
import { runUntilCancellation } from './run-cancellation';
import { bindInlineMcpOwner, renewInlineMcpOwner } from './inline-mcp-owner';
import { RunService, type CancelledSubagentEvidence } from '../run/run.service';
import { GatewayCoreLifecycle } from './core-lifecycle';
import { SubagentRunsService, type SubagentCreationEvidence } from '../run/subagent-runs.service';
import { DELEGATE_TASK_TOOL, delegateTaskSchema, policyForRun, permitsSubagentTool, permitsSubagentMcpServer, resolveInlineMcp } from '../run/subagent-policy';
import { recordSkillActivation, recordSubagentLifecycle, recordPermissionDecision, recordApprovalGate, recordApprovalLifecycle, recordToolAuthorization, recordApprovalCancellation, canonicalPermissionInput, isReadOnlyTool, normalizeToolOutput, type PermissionDecision } from '@ocean/core';
import { PermissionService } from '../skill/permission.service';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';
import { createHash, randomUUID } from 'crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { isDeepStrictEqual } from 'node:util';
import {
  runEventSchema,
  runToolNamesSchema,
  runStepSchema,
  runRequestedMessageSchema,
  type LeasedRunJob,
  type RunEvent,
  type RunStep,
  type ToolCall,
} from '@ocean/contracts';

import { RetryableError, type RunExecutionResult } from './run-runner';
import { OutboxService } from '../run/outbox.service';
import { MetricsService } from '../obs/metrics.service';
import { traceWorkerDelivery, traceWorkerTool } from '../tracing/worker-trace';
import { AuditService } from '../audit/audit.service';
import { ToolRegistry } from '../tool/tool.registry';
import { TerminalToolError } from '../tool/tool.types';
import { GatewayHooks, type HookRunResult } from './gateway-hooks';
import { claimRun, verifyRun, LostRunOwnership } from './run-ownership';

/** TerminalToolError 由 tool.types 定义并在此 re-export（spec/外部兼容）。 */
export { TerminalToolError } from '../tool/tool.types';
class UnknownToolResult extends TerminalToolError {}

/**
 * ToolExecutor —— 单步工具执行器（Phase 4 第 4 项：幂等工具调用 + 失败分类）。
 *
 * 对应 docs/architecture/v2/worker-design-reference.md 5.2 StepExecutor.ToolCall：
 * - **幂等**：相同 `toolCall.idempotencyKey` 已存在 succeeded 步骤时直接返回缓存
 *   output，不再调用工具 execute —— 重复投递（崩溃重跑/客户端重试）不产生
 *   二次外部写操作（K4）。
 * - **步骤化**：kind=tool_call 的 RunStep（started/succeeded/failed）落库，
 *   与 run.step_started / run.step_completed / tool.completed 事件同一事务。
 * - **失败分类**：TerminalToolError（业务错误）→ run failed 终态、消息确认；
 *   其他（网络/超时/瞬时）→ run 回 queued、消息退避重试。
 */
const APPROVAL_TTL_MS = 24 * 60 * 60 * 1000;

@Injectable()
export class ToolExecutor {
  constructor(
    @Inject('PRISMA_CLIENT') private readonly prisma: PrismaClient,
    private readonly registry: ToolRegistry,
    private readonly outbox: OutboxService,
    private readonly metrics: MetricsService,
    private readonly audit: AuditService,
    private readonly permissions: PermissionService = new PermissionService(undefined, undefined, prisma),
    private readonly hooks: GatewayHooks = GatewayHooks.load(),
    @Optional() private readonly subagents?: SubagentRunsService,
    @Optional() private readonly runs?: RunService,
    @Optional() private readonly core?: GatewayCoreLifecycle,
  ) {}

  private readonly ownership = new AsyncLocalStorage<{ job: LeasedRunJob; token: string; leaseMs: number }>();

  private runBeforeToolHook(event: 'PreToolUse' | 'PermissionRequest', runId: string, spaceId: string, input: Record<string, unknown>) {
    return runUntilCancellation(
      async () => (await this.prisma.agentRun.findUnique({ where: { id: runId }, select: { status: true } }))?.status,
      signal => this.hooks.run(event, input, { spaceId, signal }),
    );
  }

  private fencedTransaction<T>(fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    const owner = this.ownership.getStore();
    if (!owner) throw new LostRunOwnership('Missing tool execution ownership');
    return this.prisma.$transaction(async (tx) => {
      await verifyRun(tx, owner.job, owner.token, owner.leaseMs);
      return fn(tx);
    });
  }

  async execute(job: LeasedRunJob): Promise<RunExecutionResult> {
    if (job.topic !== 'tool.requested') {
      throw new Error(`ToolExecutor received unexpected topic: ${job.topic}`);
    }
    const token = randomUUID();
    const leaseMs = Number(process.env.WORKER_LEASE_MS ?? 30_000);
    if (!Number.isSafeInteger(leaseMs) || leaseMs < 1000) throw new Error('Invalid WORKER_LEASE_MS');
    const claimed = await this.prisma.$transaction((tx) => claimRun(tx, job, token, leaseMs));
    if (!claimed) {
      const run = await this.prisma.agentRun.findUnique({
        where: { id: job.payload.runId },
        select: { id: true, userId: true, status: true },
      });
      if (!run) return { jobId: job.id, runId: job.payload.runId, status: 'failed', retryable: false, error: `Run ${job.payload.runId} not found` };
      if (run.userId !== job.payload.userId) {
        return { jobId: job.id, runId: job.payload.runId, status: 'failed', retryable: false, error: `Run ${job.payload.runId} does not belong to user ${job.payload.userId}` };
      }
      if (run.status === 'queued' || run.status === 'running') {
        // Still runnable: another owner or an expired attempt is a retryable
        // claim miss. Acknowledging here would silently lose this delivery.
        return { jobId: job.id, runId: job.payload.runId, status: 'failed', retryable: true, error: 'Run ownership unavailable' };
      }
      return { jobId: job.id, runId: job.payload.runId, status: 'succeeded' };
    }
    return this.ownership.run({ job, token, leaseMs }, async () => {
      try {
        return await traceWorkerDelivery('tool', { runId: job.payload.runId, jobId: job.id }, () => this.executeOwned(job), job.traceparent);
      } finally {
        await this.prisma.$executeRaw(Prisma.sql`UPDATE agent_runs SET "executionToken" = NULL, "executionJobId" = NULL WHERE id = ${job.payload.runId} AND "executionToken" = ${token}`).catch(() => undefined);
      }
    });
  }

  private async executeOwned(job: LeasedRunJob): Promise<RunExecutionResult> {
    if (job.topic !== 'tool.requested') {
      throw new Error(`ToolExecutor received unexpected topic: ${job.topic}`);
    }
    const { runId, userId, toolCall } = job.payload;
    this.metrics.inc('tool.executed', { tool: toolCall?.name ?? 'unknown' });
    let invocationStarted = false;
    let executionInput = toolCall.input;
    try {
      // 1) 幂等检查：同 run + 同 idempotencyKey 的 succeeded tool_call 步骤 → 缓存命中
      if (toolCall.idempotencyKey) {
        const cached = await this.findSucceededByIdempotencyKey(
          runId,
          toolCall.idempotencyKey,
          toolCall,
        );
        if (cached) {
          // 缓存命中：工具此前已成功执行，不产生二次副作用。
          // 若为 Agent Loop 驱动的 Run（存在 model_call 步骤）且尚未终结，
          // 重投 run.requested 补偿回喂续跑（崩溃窗口内 run.requested 可能丢失）。
          const run = await this.prisma.agentRun.findUnique({
            where: { id: runId },
            select: { priority: true },
          });
          await this.fencedTransaction(async (tx) => {
            await this.continueLoopIfModelDriven(
              tx,
              runId,
              userId,
              run?.priority ?? 'interactive',
            );
          });
          return {
            jobId: job.id,
            runId,
            status: 'succeeded',
            cached: true,
          };
        }
      }

      // 2) 前置校验（fail fast）：run 存在 + 归属 + 工具存在
      //    业务错误直接终态，不把 Run 置 running 后再失败
      const runCheck = await this.prisma.agentRun.findUnique({
        where: { id: runId },
        select: { id: true, userId: true, priority: true, spaceId: true, spaceType: true, status: true, metadata: true, parentRunId: true, input: true },
      });
      if (!runCheck) {
        return {
          jobId: job.id,
          runId,
          status: 'failed',
          retryable: false,
          error: `Run ${runId} not found`,
        };
      }
      if (runCheck.userId !== userId) {
        return {
          jobId: job.id,
          runId,
          status: 'failed',
          retryable: false,
          error: `Run ${runId} does not belong to user ${userId}`,
        };
      }
      if (!['queued', 'running'].includes(runCheck.status)) return { jobId: job.id, runId, status: 'succeeded' };
      const toolScope = runToolNamesSchema.safeParse((runCheck.metadata as { toolNames?: unknown } | null)?.toolNames);
      if (!toolScope.success) throw new TerminalToolError('Invalid Run tool scope.');
      let effectiveTools: string[] | undefined;
      const interaction = runCheck.metadata as { planOnly?: unknown; reviewBeforeExecution?: unknown; interactionMode?: unknown } | null;
      // A3+A4: load the run owner's own policy; the server-stamped session
      // mode is the effective mode (managed mode remains the ceiling).
      await this.permissions.ensureUserPolicy(userId);
      const sessionMode = runInteractionMode(runCheck.metadata);
      // Life-scene device turn (docs/specs/olo-device.md): bypass caps at auto
      // and payment/message actions force per-call confirmation.
      const lifeConservative = isLifeConservativeRun(runCheck.metadata);
      try { effectiveTools = planningToolScope(intersectGatewayToolNames(toolScope.data), interaction?.planOnly || interaction?.reviewBeforeExecution); }
      catch { throw new TerminalToolError('Invalid Gateway product tool scope.'); }
      let activationVerified: boolean;
      try {
        assertSelectedSkillBindings(runCheck.metadata);
        await assertSubagentSkillPreloads(this.prisma, userId, runCheck.parentRunId, runCheck.metadata,
          slug => this.permissions.evaluateToolDecision(userId, REGISTRY_SKILL_TOOL, { skill_name: slug }, undefined, sessionMode, lifeConservative));
        activationVerified = await assertSelectedSkillActivationApproved(this.prisma, runCheck.metadata, runId, userId);
      } catch (error) { throw new TerminalToolError((error as Error).message); }
      if (!permitsSubagentTool(policyForRun(runCheck.parentRunId, runCheck.metadata), toolCall.name)) throw new TerminalToolError('Subagent policy denied tool');
      const tool = this.registry.get(toolCall.name);
      if (!tool) {
        throw new TerminalToolError(`Unknown tool: ${toolCall.name}`);
      }

      if (tool.inputSchema) {
        const validated = await tool.inputSchema.safeParseAsync(toolCall.input);
        if (!validated.success) throw new TerminalToolError(`Invalid tool input: ${validated.error.message}`);
      }

      // 审批门（Phase 4.5）：需要审批的工具先创建审批，Run → waiting_for_approval
      // （不置 running）；审批通过后由 RunService 重新投递 tool.requested，
      // 本执行器从检查点（已 approved 的审批记录）续跑执行。
      const server = tool.permissionServer?.(toolCall.input);
      const permissionName = tool.permissionName?.(toolCall.input) ?? toolCall.name;
      const childMcpPolicy = policyForRun(runCheck.parentRunId, runCheck.metadata);
      if (!permitsSubagentMcpServer(childMcpPolicy, toolCall.name, server))
        throw new TerminalToolError('Subagent MCP server scope denied the requested server.');
      const childMcpCall = !!childMcpPolicy && server !== undefined && toolCall.name.startsWith('mcp_');
      // A revoked or changed operator binding is a terminal policy failure,
      // not a transient connection error. Reject before approval or dispatch.
      let inlineMcpServer: ReturnType<typeof resolveInlineMcp>;
      try {
        inlineMcpServer = childMcpCall ? resolveInlineMcp(childMcpPolicy, server) : undefined;
      } catch (error) {
        throw new TerminalToolError(error instanceof Error ? error.message : 'Invalid inline MCP binding');
      }
      if (!permitsSubagentTool(childMcpPolicy, permissionName)) {
        throw new TerminalToolError('Subagent permission scope denied the requested tool.');
      }
      const ruleDecision = this.permissions.evaluateToolDecision(
        userId, permissionName, toolCall.input, server, sessionMode, lifeConservative,
      );
      const lifeForcedCategory = lifeConservative
        ? lifeConfirmationCategory({
          toolName: toolCall.name,
          permissionName,
          declared: tool.lifeConfirmation,
        })
        : undefined;
      // Auto classifier reviews only a default ask; audit every verdict.
      // userRequest is the ROOT run's stored user input (AgentRun.input is
      // already persisted at creation; a child run's input is the parent
      // model's task text and must not pose as user authorization). Core
      // truncates it for the prompt; no reasoning/tool output is passed.
      let rootInput = runCheck.input;
      let ancestorId = runCheck.parentRunId;
      for (let depth = 0; ancestorId && depth < 4; depth += 1) {
        const ancestor = await this.prisma.agentRun.findUnique({
          where: { id: ancestorId },
          select: { input: true, parentRunId: true, userId: true },
        });
        if (!ancestor || ancestor.userId !== userId) { rootInput = ''; break; }
        rootInput = ancestor.input;
        ancestorId = ancestor.parentRunId;
      }
      // Forced-confirmation actions never reach the classifier: a
      // classifier allow must not substitute for the human confirm.
      // A hard deny still wins and stays a deny.
      const decision: PermissionDecision = lifeForcedCategory
        && ruleDecision.action !== 'deny'
        ? {
          ...ruleDecision,
          action: 'ask',
          source: 'rule',
          ruleId: lifeForcedConfirmationRuleId(lifeForcedCategory),
          reason: lifeForcedCategory === 'payment'
            ? 'Payment actions in the life scene always require human confirmation.'
            : 'Message actions in the life scene always require human confirmation.',
        }
        : await this.permissions.resolveAutoDecision(
        userId, permissionName, toolCall.input, {
          decision: ruleDecision,
          mcpServer: server,
          sessionMode,
          lifeConservative,
          userRequest: rootInput || undefined,
          modelId: typeof (runCheck.metadata as { modelId?: unknown } | null)?.modelId === 'string'
            ? (runCheck.metadata as { modelId: string }).modelId
            : undefined,
          sessionKey: typeof (runCheck.metadata as { sessionId?: unknown } | null)?.sessionId === 'string'
            ? (runCheck.metadata as { sessionId: string }).sessionId
            : runId,
          audit: record => {
            void this.audit.record({
              actorUserId: userId,
              action: 'permission.auto_classifier',
              spaceId: runCheck.spaceId,
              runId,
              toolName: toolCall.name,
              inputJson: { ...record, ...(lifeConservative ? { scene: 'olo-life' } : {}) },
              authorization: record.outcome,
            }).catch(() => { /* audit failure must not change authorization */ });
          },
        },
      );
      recordPermissionDecision('worker', { runId, jobId: job.id, invocationId: toolCall.id }, decision.action);
      const metadata = runCheck.metadata as { sessionId?: unknown; nonInteractive?: unknown; sdkApproval?: unknown; toolNames?: unknown; selectedSkillApprovalTools?: unknown; selectedSkillBindings?: unknown; selectedSkillGuidance?: unknown } | null;
      const nonInteractive = metadata?.nonInteractive === true;
      const authorizeSkill = (slug: string) => this.permissions.evaluateToolDecision(userId, REGISTRY_SKILL_TOOL, { skill_name: slug }, undefined, sessionMode, lifeConservative);
      const dynamicSkills = this.core
        ? await activeRegistrySkills(this.prisma, runId, userId, authorizeSkill).catch(error => { throw new TerminalToolError((error as Error).message); }) : [];
      let dynamicReceipt: ReturnType<typeof validateRegistryActivation> | undefined;
      let permissionDenial: string | undefined;
      if (toolCall.name === 'memory'
          && ((runCheck.metadata as { memoryEnabled?: unknown; incognito?: unknown } | null)?.memoryEnabled === false
            || (runCheck.metadata as { incognito?: unknown } | null)?.incognito === true)) {
        // A5 defense in depth: session/global-off and incognito runs
        // never write memory, even if a stale tool scope lists it.
        permissionDenial = 'Memory is turned off for this Run.';
      } else if (effectiveTools !== undefined && !effectiveTools.includes(toolCall.name)) {
        permissionDenial = `Tool ${toolCall.name} is disabled for this Run.`;
      } else if (decision.action === 'deny') {
        permissionDenial = `Permission Denied: ${toolCall.name} (${decision.reason}${decision.ruleId ? `; ${decision.ruleId}` : ''}; policy ${decision.policyVersion})`;
      }
      if (!permissionDenial && !skillScopesAllowTool(toolCall.name, dynamicSkills.map(skill => skill.allowedTools)))
        permissionDenial = 'Tool is denied by the active registry Skill scope.';
      if (!permissionDenial && toolCall.name === REGISTRY_SKILL_TOOL) {
        if (!this.core || runCheck.parentRunId) permissionDenial = 'Registry Skill activation is unavailable in this Run.';
        else {
          const parsed = registrySkillInput.parse(toolCall.input);
          const modelStep = await this.prisma.runStep.findFirst({ where: { runId, kind: 'model_call', status: 'succeeded' }, orderBy: { seq: 'desc' }, select: { output: true } });
          const calls = (modelStep?.output as Prisma.JsonObject | null | undefined)?.toolCalls;
          const proposed = Array.isArray(calls) && calls.some(call => call && typeof call === 'object' && !Array.isArray(call) &&
            call.id === toolCall.id && call.name === REGISTRY_SKILL_TOOL && canonicalPermissionInput(call.input) === canonicalPermissionInput(toolCall.input));
          const item = proposed ? await findRegistrySkill(this.prisma, userId, parsed) : undefined;
          if (!item) permissionDenial = 'Skill is unavailable, changed or not model-invocable.';
          else {
            try {
              if (item.forkAgent && (!Array.isArray(calls) || calls.length !== 1)) throw new Error('Fork Skill requires a separate model turn');
              dynamicReceipt = validateRegistryActivation(dynamicSkills, item, parsed);
            }
            catch (error) { permissionDenial = (error as Error).message; }
          }
        }
      }
      if (permissionDenial && !nonInteractive) throw new TerminalToolError(permissionDenial);

      const hookInput = {
        tool_name: toolCall.name,
        tool_input: toolCall.input,
        tool_use_id: toolCall.id,
        run_id: runId,
        user_id: userId,
        space_id: runCheck.spaceId,
      };
      if (!permissionDenial) {
        const preHook = await this.runBeforeToolHook('PreToolUse', runId, runCheck.spaceId, hookInput);
        if (!preHook) return { jobId: job.id, runId, status: 'succeeded' };
        if (preHook.blocked) throw new TerminalToolError(`Hook blocked tool ${toolCall.name}: ${preHook.reason}`);
      }

      const sdkApproval = nonInteractive && metadata?.sdkApproval === true;
      const priorSDKApproval = sdkApproval && !permissionDenial
        ? await this.prisma.runApproval.findFirst({ where: { runId, toolCallId: toolCall.id }, select: { id: true } })
        : null;
      const skillRequiresApproval = skillRequiresToolApproval([toolCall.name, permissionName], [
        Array.isArray(metadata?.selectedSkillApprovalTools) ? metadata.selectedSkillApprovalTools : undefined,
        ...dynamicSkills.map(skill => skill.requiresApproval),
        policyForRun(runCheck.parentRunId, runCheck.metadata)?.skillApprovalTools,
      ]);
      const activationRequiresApproval = !!dynamicReceipt?.allowedTools?.length && !skillActivationAuthorizesCommand(decision);
      const commandScopes = () => selectedSkillCommandScopes(runCheck.metadata,
        slug => this.permissions.evaluateToolDecision(userId, 'activate_skill', { skill_name: slug }, undefined, sessionMode, lifeConservative), activationVerified);
      let commandAllowed = false;
      try {
        const command = skillCommandAllows([toolCall.name], commandScopes(), decision,
          Boolean(tool.requiresApproval || childMcpCall || skillRequiresApproval || activationRequiresApproval || priorSDKApproval), toolCall.input, undefined, server);
        commandAllowed = toolCall.name !== REGISTRY_SKILL_TOOL && command && !lifeForcedCategory;
      } catch (error) { throw new TerminalToolError((error as Error).message); }
      const requiresApproval = tool.requiresApproval || childMcpCall || skillRequiresApproval || activationRequiresApproval ||
        Boolean(lifeForcedCategory) ||
        (decision.action === 'ask' && !commandAllowed) || Boolean(priorSDKApproval);
      // Bind approval artifacts to the frozen, server-validated Skill selection.
      // Keep the live host policy version separate for hook and replacement checks.
      const inherited = policyForRun(runCheck.parentRunId, runCheck.metadata);
      const hasSkillSelection = childMcpCall || inherited?.skillApprovalTools !== undefined || inherited?.skillToolScopes !== undefined || metadata?.selectedSkillBindings !== undefined ||
        metadata?.selectedSkillGuidance !== undefined || metadata?.selectedSkillApprovalTools !== undefined ||
        dynamicSkills.length > 0 || toolCall.name === REGISTRY_SKILL_TOOL;
      // Registry binding has already been validated against frozen guidance.
      const bindings = Array.isArray(metadata?.selectedSkillBindings)
        ? metadata.selectedSkillBindings.map(binding => [
          binding.id, binding.source, binding.revision, binding.allowedTools ?? null, binding.requiresApproval ?? null,
        ]) : null;
      const approvalDecision: PermissionDecision = hasSkillSelection ? {
        ...decision,
        policyVersion: skillApprovalPolicyVersion(decision.policyVersion, skillPermissionContextDigest(runId, [
          bindings, metadata?.selectedSkillGuidance ?? null, metadata?.selectedSkillApprovalTools ?? null,
          metadata?.toolNames ?? null, (runCheck.metadata as Prisma.JsonObject | null)?.selectedSkillCommandPolicyVersion ?? null,
          (runCheck.metadata as Prisma.JsonObject | null)?.selectedSkillActivationPolicyVersion ?? null,
          (runCheck.metadata as Prisma.JsonObject | null)?.selectedSkillActivationApprovalId ?? null,
          ...(childMcpCall ? [['agent-mcp-v2', inherited?.mcpServers ?? [], inherited?.toolScopes ?? [], inherited?.inlineMcpBindings ?? null]] : []),
          ...(inherited?.skillToolScopes || inherited?.skillApprovalTools ? [[inherited.skillToolScopes ?? null, inherited.skillApprovalTools ?? null]] : []),
          ...(dynamicSkills.length || dynamicReceipt ? [dynamicSkills.map(skill => [skill.id, skill.revision, skill.policyVersion, skill.allowedTools ?? null, skill.requiresApproval ?? null]),
            dynamicReceipt ? [dynamicReceipt.id, dynamicReceipt.skillRevision] : null] : []),
        ]), 'worker'),
      } : decision;
      // Like CLI scoped approval, Skill approvals are once-only until a dedicated
      // Run-local command grant contract exists. Never borrow Session authority.
      const sessionId = !hasSkillSelection && !decision.managedRulesOnly && typeof metadata?.sessionId === 'string'
        ? metadata.sessionId || undefined
        : undefined;
      const argsHash = createHash('sha256').update(canonicalPermissionInput(toolCall.input)).digest('hex');
      let sessionGranted = false;
      let hookGranted = false;
      let updatedInput: Record<string, unknown> | undefined;
      if (!permissionDenial && requiresApproval) {
        sessionGranted = Boolean(!priorSDKApproval && sessionId && decision.source !== 'rule'
          && await this.hasSessionGrant(userId, sessionId, toolCall, argsHash, approvalDecision.policyVersion));
        // Forced confirmation hangs on the approval gate even in a
        // non-interactive device turn; it is never auto-allowed or
        // silently denied for lack of a live prompt.
        if (!sessionGranted && nonInteractive && !lifeForcedCategory) {
          const verdict: HookRunResult | null = priorSDKApproval ? { blocked: false, reason: '' }
            : await this.runBeforeToolHook('PermissionRequest', runId, runCheck.spaceId, hookInput)
            .catch((error): HookRunResult => ({ blocked: true, reason: error instanceof Error ? error.message : String(error) }));
          if (!verdict) return { jobId: job.id, runId, status: 'succeeded' };
          if (verdict.interrupt) {
            const runs = this.runs;
            if (!runs) throw new TerminalToolError(verdict.reason);
            const childEvidence: CancelledSubagentEvidence[] = [];
            const cancelledCount = await this.fencedTransaction(tx => runs.cancelInTransaction(tx, runId, userId, childEvidence));
            for (const item of childEvidence) recordSubagentLifecycle('worker', item.parentRunId, item.childRunId, item.stepId, 'cancelled');
            recordApprovalCancellation('worker', { runId, jobId: job.id }, cancelledCount);
            return { jobId: job.id, runId, status: 'succeeded' };
          }
          hookGranted = verdict.permission === 'allow';
          if (hookGranted && this.permissions.getPolicyVersion(userId, sessionMode, lifeConservative) !== decision.policyVersion) {
            permissionDenial = 'Permission settings changed while the hook was deciding.';
            hookGranted = false;
          }
          if (hookGranted && verdict.updatedPermissions?.length) {
            permissionDenial = 'A Gateway permission hook cannot update shared settings for an individual Run.';
            hookGranted = false;
          }
          if (hookGranted) updatedInput = verdict.updatedInput;
          if (!hookGranted && !permissionDenial) {
            if (sdkApproval && !verdict.blocked && !verdict.permission) {
              const gate = await this.ensureApproval(runId, userId, toolCall, approvalDecision, argsHash, sessionId);
              recordApprovalGate({ runId, jobId: job.id, invocationId: toolCall.id }, gate);
              if (gate.approvalId && (gate.executable || gate.rejected)) {
                const step = await this.prisma.runStep.findUnique({
                  where: { id: gate.approvalId }, select: { runId: true, kind: true, checkpoint: true },
                });
                if (step?.runId !== runId || step.kind !== 'approval') throw new TerminalToolError('Approval checkpoint is missing.');
                const checkpoint = step.checkpoint as Prisma.JsonObject | null;
                if (gate.rejected && checkpoint?.continueOnDeny === true) {
                  permissionDenial = typeof checkpoint.feedback === 'string' && checkpoint.feedback
                    ? `Permission denied by user. User feedback: ${checkpoint.feedback.slice(0, 2000)}`
                    : `SDK host denied tool ${toolCall.name}.`;
                }
                const stored = gate.executable ? checkpoint?.updatedInput : undefined;
                if (stored !== undefined) {
                  if (!stored || typeof stored !== 'object' || Array.isArray(stored)) throw new TerminalToolError('Invalid approval checkpoint input.');
                  updatedInput = stored;
                }
              }
              if (!gate.executable && !permissionDenial) return { jobId: job.id, runId, status: 'succeeded' };
            } else {
              permissionDenial = verdict.reason || `Tool ${toolCall.name} requires approval, which is unavailable in non-interactive mode.`;
            }
          }
        } else if (!sessionGranted) {
          const gate = await this.ensureApproval(runId, userId, toolCall, approvalDecision, argsHash, sessionId);
              recordApprovalGate({ runId, jobId: job.id, invocationId: toolCall.id }, gate);
          if (!gate.executable) {
            // A8: rejected with feedback resumes the Run; settle this call
            // as a tool error carrying the feedback to the model instead
            // of leaving the re-queued Run stuck. A plain rejection never
            // re-queues (decide cancels), so it just returns here.
            if (gate.rejected && gate.approvalId) {
              const step = await this.prisma.runStep.findUnique({
                where: { id: gate.approvalId }, select: { runId: true, kind: true, checkpoint: true },
              });
              const checkpoint = step?.runId === runId && step.kind === 'approval'
                ? step.checkpoint as Prisma.JsonObject | null : null;
              if (checkpoint?.continueOnDeny === true && typeof checkpoint.feedback === 'string' && checkpoint.feedback) {
                permissionDenial = `Permission denied by user. User feedback: ${checkpoint.feedback.slice(0, 2000)}`;
              }
            }
            if (!permissionDenial) return { jobId: job.id, runId, status: 'succeeded' };
          }
        }
      }

      if (!permissionDenial && updatedInput !== undefined && !isDeepStrictEqual(updatedInput, toolCall.input) && (toolCall.name === REGISTRY_SKILL_TOOL || childMcpCall))
        permissionDenial = 'Skill activation or child MCP approval cannot replace the bound input.';
      if (!permissionDenial && updatedInput !== undefined && !isDeepStrictEqual(updatedInput, toolCall.input)) {
        const parsed = await tool.inputSchema?.safeParseAsync(updatedInput);
        if (!parsed?.success || !parsed.data || typeof parsed.data !== 'object' || Array.isArray(parsed.data)) {
          permissionDenial = 'Invalid replacement tool input.';
        } else {
          const replacement = parsed.data as Record<string, unknown>;
          const name = tool.permissionName?.(replacement) ?? toolCall.name;
          const replacementServer = tool.permissionServer?.(replacement);
          const replacementDecision = this.permissions.evaluateToolDecision(userId, name, replacement, replacementServer, sessionMode, lifeConservative);
          if (!permitsSubagentTool(policyForRun(runCheck.parentRunId, runCheck.metadata), name)
            || !permitsSubagentMcpServer(childMcpPolicy, toolCall.name, replacementServer)
            || replacementDecision.action === 'deny' || replacementDecision.policyVersion !== decision.policyVersion) {
            permissionDenial = 'Permission policy denied the replacement tool input.';
          } else {
            executionInput = replacement;
            const updatedPreHook = await this.runBeforeToolHook('PreToolUse', runId, runCheck.spaceId, { ...hookInput, tool_input: executionInput });
            if (!updatedPreHook) return { jobId: job.id, runId, status: 'succeeded' };
            if (updatedPreHook.blocked) permissionDenial = updatedPreHook.reason || 'Hook blocked the replacement tool input.';
            if (this.permissions.getPolicyVersion(userId, sessionMode, lifeConservative) !== decision.policyVersion) {
              permissionDenial = 'Permission settings changed before the replacement could execute.';
            }
          }
        }
      }

      // Re-evaluate the live Host policy after asynchronous hooks and approval
      // lookup, before claiming either a delegation or a tool side effect.
      if (hasSkillSelection && !permissionDenial) {
        const live = this.permissions.evaluateToolDecision(
          userId, tool.permissionName?.(executionInput) ?? toolCall.name, executionInput,
          tool.permissionServer?.(executionInput), sessionMode, lifeConservative,
        );
        if (live.action === 'deny' || live.policyVersion !== decision.policyVersion)
          permissionDenial = 'Permission settings changed before Skill tool execution.';
      }

      if (permissionDenial) {
        const modelStep = await this.prisma.runStep.findFirst({
          where: { runId, kind: 'model_call' },
          select: { id: true },
        });
        if (!modelStep) throw new TerminalToolError(permissionDenial);
      }

      if (dynamicReceipt?.forkAgent && !permissionDenial) {
        if (!this.subagents || !this.core) throw new TerminalToolError('Durable Fork Skill execution is unavailable.');
        const subagents = this.subagents; const core = this.core; const receipt = dynamicReceipt;
        const input = registrySkillInput.parse(executionInput);
        const evidence: SubagentCreationEvidence[] = [];
        await this.fencedTransaction(async tx => {
          // Both durable claim and child/outbox creation commit together.
          await core.prepareToolExecution(tx, runId, { id: toolCall.id, name: toolCall.name, input });
          await subagents.createInTransaction(tx, runId, userId, {
            toolCallId: toolCall.id, agent: receipt.forkAgent!, prompt: 'Fork Skill: ' + input.skill_name,
          }, true, evidence, { input, skillId: receipt.id, policyVersion: decision.policyVersion });
        });
        for (const item of evidence) recordSubagentLifecycle('worker', runId, item.childRunId, item.stepId, 'queued');
        return { jobId: job.id, runId, status: 'succeeded' };
      }

      if (toolCall.name === DELEGATE_TASK_TOOL && !permissionDenial) {
        if (!this.subagents) throw new TerminalToolError('Subagent execution is unavailable.');
        const args = delegateTaskSchema.parse(executionInput);
        const subagents = this.subagents;
        const evidence: SubagentCreationEvidence[] = [];
        await this.fencedTransaction(async (tx) => {
          const modelStep = await tx.runStep.findFirst({
            where: { runId, kind: 'model_call', status: 'succeeded' },
            orderBy: { seq: 'desc' },
            select: { output: true },
          });
          const calls = (modelStep?.output as Prisma.JsonObject | null | undefined)?.toolCalls;
          if (!Array.isArray(calls) || !calls.some(call =>
            call && typeof call === 'object' && !Array.isArray(call)
            && call.id === toolCall.id && call.name === DELEGATE_TASK_TOOL
            && canonicalPermissionInput(call.input) === canonicalPermissionInput(toolCall.input))) {
            throw new TerminalToolError('Delegation must come from the current model turn.');
          }
          await subagents.createInTransaction(tx, runId, userId, {
            toolCallId: toolCall.id, agent: args.agent, prompt: args.task,
          }, true, evidence);
        });
        for (const item of evidence) recordSubagentLifecycle('worker', runId, item.childRunId, item.stepId, 'queued');
        return { jobId: job.id, runId, status: 'succeeded' };
      }

      // 3) 接管：置 running（幂等处理崩溃遗留）
      const active = await this.fencedTransaction(async (tx) => {
        const run = await tx.agentRun.findUnique({
          where: { id: runId },
          select: { status: true },
        });
        if (!run || !['queued', 'running'].includes(run.status)) return false;
        const claimed = await tx.agentRun.updateMany({ where: { id: runId, userId, status: { in: ['queued', 'running'] } }, data: { status: 'running' } });
        if (!claimed.count) return false;
        if (run && run.status !== 'running') {
          await tx.agentRun.update({
            where: { id: runId },
            data: { status: 'running' },
          });
          await this.appendEvent(tx, runId, {
            id: randomUUID(),
            runId,
            sequence: await this.nextSequence(tx, runId),
            occurredAt: new Date().toISOString(),
            type: 'run.status_changed',
            status: 'running',
          });
        }
        return true;
      });
      if (!active) return { jobId: job.id, runId, status: 'succeeded' };

      // 4) 步骤 started（崩溃续跑复用 started 步骤，不重复写 step_started）
      const step = await this.ensureStepStarted(runId, toolCall, executionInput);
      if (!step) return { jobId: job.id, runId, status: 'succeeded' };
      if (this.core) await this.fencedTransaction(tx => this.core!.prepareToolExecution(
        tx, runId, { id: toolCall.id, name: toolCall.name, input: executionInput },
      ));

      let output: Prisma.InputJsonValue;
      let hookFeedback: string | undefined;
      if (permissionDenial) {
        output = { error: permissionDenial };
      } else {
        // 5) 执行工具（先审计：谁/哪个 Space/因何授权）。
        // A10 audit caliber: metadata only, same as Desktop-local return —
        // the full input already lives on the run step; the audit row
        // pins it by argsHash + key names instead of duplicating content.
        await this.audit.record({
          actorUserId: userId,
          action: 'tool.execute',
          spaceId: runCheck.spaceId,
          runId,
          toolName: toolCall.name,
          inputJson: {
            source: 'gateway',
            argsHash: createHash('sha256')
              .update(canonicalPermissionInput(executionInput)).digest('hex'),
            inputKeys: Object.keys(executionInput).sort().slice(0, 64),
          },
          authorization: (commandAllowed ? `command:${approvalDecision.policyVersion}` : sessionGranted ? `session:${approvalDecision.policyVersion}` : hookGranted ? 'hook:PermissionRequest' : requiresApproval ? 'approval' : `policy:${decision.source}:${decision.policyVersion}`) + `:mode:${this.permissions.getMode(userId, sessionMode, lifeConservative)}`,
        });
        if (hasSkillSelection) {
          if (dynamicSkills.length) await activeRegistrySkills(this.prisma, runId, userId, authorizeSkill);
          if (activationVerified) await assertSelectedSkillActivationApproved(this.prisma, runCheck.metadata, runId, userId);
          if (commandAllowed && !skillCommandAllows([toolCall.name], commandScopes(), decision, false, executionInput, undefined, tool.permissionServer?.(executionInput)))
            throw new TerminalToolError('Skill command authorization changed before execution.');
          const live = this.permissions.evaluateToolDecision(
            userId, tool.permissionName?.(executionInput) ?? toolCall.name, executionInput,
            tool.permissionServer?.(executionInput), sessionMode, lifeConservative,
          );
          if (live.action === 'deny' || live.policyVersion !== decision.policyVersion)
            throw new TerminalToolError('Permission settings changed before Skill tool execution.');
        }
        const inlineMcpSession = inlineMcpServer && server ? await this.fencedTransaction(async tx => {
          const owner = this.ownership.getStore()!;
          const binding = await bindInlineMcpOwner(tx, runId, userId, owner.job.id, server);
          return { ...binding, runId, renew: async () => {
            try { if (!resolveInlineMcp(childMcpPolicy, server)) return false; } catch { return false; }
            return renewInlineMcpOwner(this.prisma, runId, userId, binding.workerId);
          } };
        }) : undefined;
        invocationStarted = true;
        try {
          output = await traceWorkerTool({ runId, stepId: step.id, invocationId: toolCall.id }, async () => {
            recordToolAuthorization('worker', { runId, stepId: step.id, invocationId: toolCall.id }, commandAllowed ? 'command' : sessionGranted ? 'session' : hookGranted ? 'hook' : requiresApproval ? 'approval' : 'policy');
            const context = {
              runId, userId, spaceId: runCheck.spaceId, toolCallId: toolCall.id,
              // Unified memory domain is server-stamped from the run
              // row, never from tool input (docs/specs/memory.md).
              memoryDomain: memoryDomainForRun({
                spaceType: runCheck.spaceType,
                productProfile: (runCheck.metadata as { productProfile?: unknown } | null)?.productProfile,
                chatUserMessageId: (runCheck.metadata as { chatUserMessageId?: unknown } | null)?.chatUserMessageId,
              }),
              sessionId: typeof (runCheck.metadata as { sessionId?: unknown } | null)?.sessionId === 'string'
                ? (runCheck.metadata as { sessionId: string }).sessionId
                : undefined,
              memoryEnabled:
                (runCheck.metadata as { memoryEnabled?: unknown } | null)?.memoryEnabled !== false
                && (runCheck.metadata as { incognito?: unknown } | null)?.incognito !== true,
              userRequest: runCheck.input,
            };
            if (inlineMcpServer) {
              // Re-read the operator config at the actual execution boundary.
              const current = resolveInlineMcp(childMcpPolicy, server);
              if (!current) throw new TerminalToolError('Missing bound inline MCP configuration');
              const result = await runUntilCancellation(
                async () => (await this.prisma.agentRun.findUnique({ where: { id: runId }, select: { status: true } }))?.status,
                async signal => ({ output: await tool.execute(executionInput, { ...context, inlineMcpServer: current, inlineMcpSession, signal }) }),
              );
              if (!result) throw new TerminalToolError('Inline MCP Run cancelled');
              return normalizeToolOutput(result.output) as Prisma.InputJsonValue;
            }
            return normalizeToolOutput(await tool.execute(executionInput, context)) as Prisma.InputJsonValue;
          });
          if (dynamicReceipt) {
            if (!isDeepStrictEqual(output, dynamicReceipt)) throw new TerminalToolError('Registry Skill changed before activation.');
            output = { ...dynamicReceipt, activationPolicyVersion: decision.policyVersion };
          }
        } catch (error) {
          await this.hooks.run('ToolUseFailure', { ...hookInput, tool_input: executionInput, error: error instanceof Error ? error.message : String(error) }, { spaceId: runCheck.spaceId });
          throw error;
        }
        const postHook = await this.hooks.run('PostToolUse', { ...hookInput, tool_input: executionInput, tool_response: output }, { spaceId: runCheck.spaceId });
        if (postHook.blocked) {
          const modelStep = await this.prisma.runStep.findFirst({ where: { runId, kind: 'model_call' }, select: { id: true } });
          // Standalone tool calls have no model continuation to consume the gate.
          if (!modelStep) throw new TerminalToolError(`Hook blocked tool result ${toolCall.name}: ${postHook.reason}`);
          hookFeedback = postHook.reason || 'Review the tool result before continuing.';
        }
      }

      // 6) 完成：step succeeded + step_completed + tool.completed；
      //    Agent Loop 驱动的 Run（存在 model_call 步骤）→ Run queued + 重投
      //    run.requested 回喂模型续跑；纯工具 Run → Run succeeded（现状）。
      let skillActivated = false;
      await this.fencedTransaction(async (tx) => {
        const active = await tx.agentRun.updateMany({ where: { id: runId, userId, status: 'running' }, data: { status: 'running' } });
        if (!active.count) return;
        await tx.runStep.update({
          where: { id: step.id },
          data: {
            status: 'succeeded',
            output,
            ...(hookFeedback ? { checkpoint: { hookFeedback } } : {}),
            completedAt: new Date(),
          },
        });
        await this.appendEvent(tx, runId, {
          id: randomUUID(),
          runId,
          sequence: await this.nextSequence(tx, runId),
          occurredAt: new Date().toISOString(),
          type: 'run.step_completed',
          step: this.toStepContract({
            id: step.id,
            runId,
            seq: step.seq,
            kind: 'tool_call',
            status: 'succeeded',
            input: toolCall,
            output,
          }),
        });
        await this.appendEvent(tx, runId, {
          id: randomUUID(),
          runId,
          sequence: await this.nextSequence(tx, runId),
          occurredAt: new Date().toISOString(),
          type: 'tool.completed',
          toolCallId: toolCall.id,
          result: output,
        });

        const currentRun = await tx.agentRun.findUnique({ where: { id: runId }, select: { status: true } });
        if (currentRun?.status === 'cancelled') return;

        const loop = await this.continueLoopIfModelDriven(
          tx,
          runId,
          userId,
          runCheck.priority,
        );
        if (this.core && dynamicReceipt && !permissionDenial) {
          await this.core.activateRegistrySkill(tx, runId, {
            id: dynamicReceipt.id, source: 'registry', revision: dynamicReceipt.skillRevision,
            allowedTools: dynamicReceipt.allowedTools, requiresApproval: dynamicReceipt.requiresApproval,
          });
          skillActivated = true;
        }
        if (this.core) await this.core.settleQueuedTool(
          tx, runId, toolCall.id,
          permissionDenial || (output && typeof output === 'object' && !Array.isArray(output) && 'error' in output)
            ? 'failed' : 'succeeded',
          output, !loop,
        );
        if (loop) {
          await tx.agentRun.update({
            where: { id: runId },
            data: { status: 'queued' },
          });
          await this.appendEvent(tx, runId, {
            id: randomUUID(),
            runId,
            sequence: await this.nextSequence(tx, runId),
            occurredAt: new Date().toISOString(),
            type: 'run.status_changed',
            status: 'queued',
          });
        } else {
          await tx.agentRun.update({
            where: { id: runId },
            data: { status: 'succeeded' },
          });
          await this.appendEvent(tx, runId, {
            id: randomUUID(),
            runId,
            sequence: await this.nextSequence(tx, runId),
            occurredAt: new Date().toISOString(),
            type: 'run.status_changed',
            status: 'succeeded',
          });
        }
      });
      if (skillActivated) recordSkillActivation('worker', { runId, stepId: step.id, invocationId: toolCall.id }, 'invoked');

      return { jobId: job.id, runId, status: 'succeeded' };
    } catch (error) {
      const failure = invocationStarted && (executionInput !== toolCall.input || !isReadOnlyTool(toolCall.name, executionInput))
        ? new UnknownToolResult(`Tool result unknown; automatic replay prohibited: ${error instanceof Error ? error.message : String(error)}`) : error;
      return this.handleFailure(job, toolCall, failure);
    }
  }

  /** 幂等查询：同 run 内 idempotencyKey 已 succeeded 的 tool_call 步骤。 */
  private async findSucceededByIdempotencyKey(
    runId: string,
    idempotencyKey: string,
    toolCall: ToolCall,
  ): Promise<{ id: string } | null> {
    // Compare indexed and historical identities in one snapshot. Two
    // candidates already prove ambiguity; never pick the newest receipt.
    const hits = await this.prisma.runStep.findMany({
      where: { runId, kind: 'tool_call', OR: [
        { idempotencyKey },
        { input: { path: ['idempotencyKey'], equals: idempotencyKey } },
        { input: { path: ['toolCall', 'idempotencyKey'], equals: idempotencyKey } },
      ] },
      select: { id: true, status: true, input: true, idempotencyKey: true },
      take: 2,
    });
    if (hits.length > 1) throw new UnknownToolResult('Ambiguous tool journal; automatic replay prohibited.');
    const hit = hits[0];
    if (!hit) return null;

    const entry = hit.input as Prisma.JsonObject | null;
    const storedCall = entry?.toolCall;
    const nested = storedCall && typeof storedCall === 'object' && !Array.isArray(storedCall)
      ? storedCall as Prisma.JsonObject : undefined;
    const prior = nested ?? entry;
    const recordedKeys = [hit.idempotencyKey ?? undefined, entry?.idempotencyKey, nested?.idempotencyKey]
      .filter(key => key !== undefined);
    if (!prior || !recordedKeys.length || recordedKeys.some(key => key !== idempotencyKey) ||
        (entry && Object.hasOwn(entry, 'toolCall') &&
          (!nested || Object.hasOwn(entry, 'name') || Object.hasOwn(entry, 'input'))) ||
        prior.name !== toolCall.name || !isDeepStrictEqual(prior.input, toolCall.input)) {
      throw new TerminalToolError('Idempotency key conflicts with tool or arguments.');
    }
    if (hit.status === 'succeeded') return { id: hit.id };
    // Legacy entries cannot be reclaimed through the unique-column execution
    // fence. Keep the existing bounded retry behavior for indexed read-only calls.
    if (!hit.idempotencyKey || entry?.hookUpdatedInput === true || nested?.hookUpdatedInput === true ||
        !isReadOnlyTool(toolCall.name, toolCall.input)) {
      throw new UnknownToolResult('Prior tool result unknown; automatic replay prohibited.');
    }
    return null;
  }

  private validateApproval(
    approval: { runId: string | null; userId: string | null; toolCallId: string | null; expiresAt: Date | null },
    runId: string, userId: string, toolCall: ToolCall,
  ): void {
    if (approval.runId !== runId || approval.userId !== userId || approval.toolCallId !== toolCall.id) {
      throw new TerminalToolError('Approval identity does not match the requested call.');
    }
    if (approval.expiresAt !== null && (!(approval.expiresAt instanceof Date)
      || !Number.isFinite(approval.expiresAt.getTime()) || approval.expiresAt.getTime() <= Date.now())) {
      throw new TerminalToolError('Approval expired or has an invalid expiry.');
    }
  }

  /** An approved session grant only covers the same session, tool and exact args. */
  private async hasSessionGrant(
    userId: string,
    sessionId: string,
    toolCall: ToolCall,
    argsHash: string,
    policyVersion: string,
  ): Promise<boolean> {
    const grant = await this.prisma.runApproval.findFirst({
      where: {
        userId,
        sessionId,
        toolName: toolCall.name,
        argsHash,
        scope: 'session',
        policyVersion,
        status: 'approved',
        expiresAt: { gt: new Date() },
      },
      orderBy: { createdAt: 'desc' },
    });
    return !!grant;
  }

  private async ensureApproval(
    runId: string,
    userId: string,
    toolCall: ToolCall,
    decision: PermissionDecision,
    argsHash: string,
    sessionId?: string,
  ): Promise<{ executable: boolean; rejected?: boolean; approvalId?: string }> {
    const existing = await this.prisma.runApproval.findFirst({
      where: { runId, toolCallId: toolCall.id },
      orderBy: { createdAt: 'desc' },
    });
    if (existing) {
      this.validateApproval(existing, runId, userId, toolCall);
      if (existing.toolName !== toolCall.name || !isDeepStrictEqual(existing.args, JSON.parse(JSON.stringify(toolCall.input)))) {
        throw new TerminalToolError('Approval does not match the requested tool and arguments.');
      }
      if (existing.argsHash && existing.argsHash !== argsHash) {
        throw new TerminalToolError('Approval does not match the requested argument digest.');
      }
      if (existing.status === 'rejected') return { executable: false, rejected: true, approvalId: existing.id };
      // An approved decision authorizes this exact invocation. Writing a
      // session/persistent rule (or switching to auto) as part of that
      // decision changes the policy version; that drift must not supersede
      // the approval and re-ask. Hard denial is settled before this gate.
      if ((existing.status !== 'approved' || existing.policyVersion?.startsWith('skill-v1:'))
        && (existing.policyVersion || decision.policyVersion.startsWith('skill-v1:')) && existing.policyVersion !== decision.policyVersion) {
        return this.supersedeApproval(existing, runId, userId, toolCall, decision, argsHash, sessionId);
      }
      return { executable: existing.status === 'approved', approvalId: existing.id };
    }

    let createdId: string | undefined;
    const result = await this.fencedTransaction(async (tx) => {
      const active = await tx.agentRun.updateMany({ where: { id: runId, userId, status: { in: ['queued', 'running'] } }, data: { status: 'waiting_for_approval' } });
      if (!active.count) return { executable: false };
      const fresh = await tx.runApproval.findFirst({ where: { runId, toolCallId: toolCall.id }, orderBy: { createdAt: 'desc' } });
      if (fresh) {
        this.validateApproval(fresh, runId, userId, toolCall);
        if (fresh.toolName !== toolCall.name || !isDeepStrictEqual(fresh.args, JSON.parse(JSON.stringify(toolCall.input)))
          || (fresh.argsHash && fresh.argsHash !== argsHash)) {
          throw new TerminalToolError('Approval does not match the requested tool and arguments.');
        }
        if ((fresh.policyVersion || decision.policyVersion.startsWith('skill-v1:')) && fresh.policyVersion !== decision.policyVersion) {
          return { executable: false };
        }
        if (fresh.status === 'approved') {
          await tx.agentRun.update({ where: { id: runId }, data: { status: 'queued' } });
          return { executable: true, approvalId: fresh.id };
        }
        return { executable: false };
      }
      createdId = await this.createApprovalArtifacts(tx, runId, userId, toolCall, decision, argsHash, sessionId);
      await tx.agentRun.update({
        where: { id: runId },
        data: { status: 'waiting_for_approval' },
      });
      await this.appendEvent(tx, runId, {
        id: randomUUID(),
        runId,
        sequence: await this.nextSequence(tx, runId),
        occurredAt: new Date().toISOString(),
        type: 'run.status_changed',
        status: 'waiting_for_approval',
      });
      return { executable: false };
    });
    if (createdId) recordApprovalLifecycle('worker', { runId, invocationId: toolCall.id }, 'requested', createdId);
    return result;
  }

  /** Policy changed after an approval was issued: invalidate it and request a fresh one. */
  private async supersedeApproval(
    existing: { id: string; status: string },
    runId: string,
    userId: string,
    toolCall: ToolCall,
    decision: PermissionDecision,
    argsHash: string,
    sessionId?: string,
  ): Promise<{ executable: boolean }> {
    let createdId: string | undefined;
    const result = await this.fencedTransaction(async (tx) => {
      const superseded = await tx.runApproval.updateMany({
        where: { id: existing.id, status: { in: ['pending', 'approved'] } },
        data: { status: 'superseded', decidedAt: new Date() },
      });
      if (!superseded.count) return { executable: false };
      await tx.agentRun.updateMany({
        where: { id: runId, userId, status: { in: ['queued', 'running', 'waiting_for_approval'] } },
        data: { status: 'waiting_for_approval' },
      });
      createdId = await this.createApprovalArtifacts(tx, runId, userId, toolCall, decision, argsHash, sessionId);
      return { executable: false };
    });
    if (createdId) {
      recordApprovalLifecycle('worker', { runId, invocationId: toolCall.id }, 'superseded', existing.id);
      recordApprovalLifecycle('worker', { runId, invocationId: toolCall.id }, 'requested', createdId);
    }
    return result;
  }

  private async createApprovalArtifacts(
    tx: Prisma.TransactionClient,
    runId: string,
    userId: string,
    toolCall: ToolCall,
    decision: PermissionDecision,
    argsHash: string,
    sessionId?: string,
  ): Promise<string> {
    const approvalId = randomUUID();
    const seq = await this.nextStepSeq(tx, runId);
    const inputJson = JSON.parse(JSON.stringify(toolCall)) as Prisma.InputJsonValue;
    await tx.runStep.create({
      data: { id: approvalId, runId, seq, kind: 'approval', status: 'started', input: inputJson },
    });
    await this.appendEvent(tx, runId, {
      id: randomUUID(),
      runId,
      sequence: await this.nextSequence(tx, runId),
      occurredAt: new Date().toISOString(),
      type: 'run.step_started',
      step: this.toStepContract({
        id: approvalId, runId, seq, kind: 'approval', status: 'started', input: toolCall,
      }),
    });
    const approvalExpiresAt = new Date(Date.now() + APPROVAL_TTL_MS);
    await tx.runApproval.create({
      data: {
        id: approvalId,
        runId,
        userId,
        toolCallId: toolCall.id,
        toolName: toolCall.name,
        args: toolCall.input as Prisma.InputJsonValue,
        sessionId: sessionId ?? null,
        source: 'run',
        scope: 'once',
        policyVersion: decision.policyVersion,
        policyRuleId: decision.ruleId ?? null,
        argsHash,
        expiresAt: approvalExpiresAt,
      },
    });
    await this.appendEvent(tx, runId, {
      id: randomUUID(),
      runId,
      sequence: await this.nextSequence(tx, runId),
      occurredAt: new Date().toISOString(),
      type: 'approval.requested',
      approval: {
        id: approvalId,
        runId,
        toolCallId: toolCall.id,
        status: 'pending',
        scope: 'once',
        policyVersion: decision.policyVersion,
        ruleId: decision.ruleId,
        expiresAt: approvalExpiresAt.toISOString(),
      },
    });
    return approvalId;
  }

  /**
   * Agent Loop 续跑补偿：仅当 Run 由循环驱动（存在 model_call 步骤）且未终结
   * （queued/running）时，重投 `run.requested` 让 RunRunner 回喂 tool_result
   * 继续下一轮模型调用。纯工具 Run（无 model_call）保持原语义不动。
   */
  private async continueLoopIfModelDriven(
    tx: Prisma.TransactionClient,
    runId: string,
    userId: string,
    runPriority: string,
  ): Promise<boolean> {
    const run = await tx.agentRun.findUnique({
      where: { id: runId },
      select: { status: true },
    });
    if (!run || (run.status !== 'queued' && run.status !== 'running')) {
      return false;
    }
    const modelStep = await tx.runStep.findFirst({
      where: { runId, kind: 'model_call' },
      select: { id: true },
    });
    if (!modelStep) return false;

    await this.outbox.enqueueRunRequested(
      tx,
      runRequestedMessageSchema.parse({ version: 1, runId, userId }),
      priorityRankOf(runPriority),
    );
    return true;
  }

  /** 确保 tool_call 步骤存在：新步骤创建 started + step_started 事件；崩溃续跑复用。 */
  private async ensureStepStarted(
    runId: string,
    toolCall: ToolCall,
    executionInput: ToolCall['input'],
  ): Promise<{ id: string; seq: number } | null> {
    return this.fencedTransaction(async (tx) => {
      const active = await tx.agentRun.updateMany({ where: { id: runId, status: 'running' }, data: { status: 'running' } });
      if (!active.count) return null;
      const existing = toolCall.idempotencyKey
        ? await tx.runStep.findFirst({ where: { runId, kind: 'tool_call', idempotencyKey: toolCall.idempotencyKey }, orderBy: { seq: 'desc' } })
        : await tx.runStep.findFirst({ where: { runId, kind: 'tool_call' }, orderBy: { seq: 'desc' } });
      if (existing && ['started', 'failed', 'unknown'].includes(existing.status)
        && (executionInput !== toolCall.input || (existing.input as Prisma.JsonObject | null)?.hookUpdatedInput === true || !isReadOnlyTool(toolCall.name, toolCall.input))) {
        throw new UnknownToolResult('Prior tool result unknown; automatic replay prohibited.');
      }
      if (existing && existing.status === 'started') {
        return { id: existing.id, seq: existing.seq };
      }

      const id = randomUUID();
      const seq = await this.nextStepSeq(tx, runId);
      try {
        await tx.runStep.create({
          data: {
            id,
            runId,
            seq,
            kind: 'tool_call',
            status: 'started',
            idempotencyKey: toolCall.idempotencyKey ?? null,
            input: JSON.parse(JSON.stringify({ ...toolCall, ...(executionInput !== toolCall.input && { hookUpdatedInput: true }), inputDigest: createHash('sha256').update(JSON.stringify(toolCall.input)).digest('hex'), effect: executionInput !== toolCall.input ? 'non-idempotent-write' : (this.registry.get(toolCall.name)?.effect ?? (isReadOnlyTool(toolCall.name, toolCall.input) ? 'read' : 'non-idempotent-write')) })) as Prisma.InputJsonValue,
          },
        });
      } catch (error) {
        if ((error as { code?: string }).code !== 'P2002') throw error;
        const winner = await tx.runStep.findFirst({
          where: { runId, kind: 'tool_call', idempotencyKey: toolCall.idempotencyKey ?? null },
          orderBy: { seq: 'desc' },
        });
        if (winner?.status === 'succeeded' && isReadOnlyTool(toolCall.name, toolCall.input)) {
          return { id: winner.id, seq: winner.seq };
        }
        if (!isReadOnlyTool(toolCall.name, toolCall.input)) {
          throw new UnknownToolResult('Concurrent tool call already uses this idempotency key; automatic replay prohibited.');
        }
        throw new TerminalToolError('Concurrent tool call already uses this idempotency key.');
      }
      await this.appendEvent(tx, runId, {
        id: randomUUID(),
        runId,
        sequence: await this.nextSequence(tx, runId),
        occurredAt: new Date().toISOString(),
        type: 'run.step_started',
        step: this.toStepContract({
          id,
          runId,
          seq,
          kind: 'tool_call',
          status: 'started',
          input: toolCall,
        }),
      });
      return { id, seq };
    });
  }

  private async handleFailure(
    job: LeasedRunJob,
    toolCall: ToolCall,
    error: unknown,
  ): Promise<RunExecutionResult> {
    const { runId } = job.payload;
    const message = error instanceof Error ? error.message : String(error);
    const terminal = error instanceof TerminalToolError;
    let cancelled = false;

    try {
      await this.fencedTransaction(async (tx) => {
        const active = await tx.agentRun.updateMany({ where: { id: runId, status: { in: ['queued', 'running'] } }, data: { status: 'running' } });
        cancelled = !active.count;
        if (cancelled) return;
        const latest = await tx.runStep.findFirst({
          where: { runId, kind: 'tool_call', OR: [
            { input: { path: ['id'], equals: toolCall.id } },
            { input: { path: ['toolCall', 'id'], equals: toolCall.id } },
          ] },
          orderBy: { seq: 'desc' },
        });
        if (latest && latest.status === 'started') {
          await tx.runStep.update({
            where: { id: latest.id },
            data: { status: error instanceof UnknownToolResult ? 'unknown' : 'failed', error: message, completedAt: new Date() },
          });
        }

        if (terminal) {
          if (this.core) await this.core.toolFailed(
            tx, runId, toolCall, error instanceof UnknownToolResult ? 'unknown' : 'failed',
          );
          await tx.agentRun.update({
            where: { id: runId },
            data: { status: 'failed' },
          });
          await this.appendEvent(tx, runId, {
            id: randomUUID(),
            runId,
            sequence: await this.nextSequence(tx, runId),
            occurredAt: new Date().toISOString(),
            type: 'run.failed',
            code: 'tool_execution_failed',
            message,
          });
        } else {
          await tx.agentRun.update({
            where: { id: runId },
            data: { status: 'queued' },
          });
          await this.appendEvent(tx, runId, {
            id: randomUUID(),
            runId,
            sequence: await this.nextSequence(tx, runId),
            occurredAt: new Date().toISOString(),
            type: 'run.status_changed',
            status: 'queued',
          });
        }
      });
    } catch (finalizeError) {
      return {
        jobId: job.id,
        runId,
        status: 'failed',
        retryable: true,
        error:
          finalizeError instanceof Error
            ? finalizeError.message
            : String(finalizeError),
      };
    }

    if (cancelled) return { jobId: job.id, runId, status: 'succeeded' };
    return {
      jobId: job.id,
      runId,
      status: 'failed',
      retryable: !terminal,
      error: message,
    };
  }

  private toStepContract(step: {
    id: string;
    runId: string;
    seq: number;
    kind: 'tool_call' | 'approval';
    status: 'started' | 'succeeded' | 'failed' | 'interrupted';
    input?: unknown;
    output?: unknown;
    error?: string;
  }): RunStep {
    return runStepSchema.parse({
      id: step.id,
      runId: step.runId,
      seq: step.seq,
      kind: step.kind,
      status: step.status,
      input: step.input,
      output: step.output,
      error: step.error,
      startedAt: new Date().toISOString(),
      completedAt:
        step.status === 'succeeded' || step.status === 'failed'
          ? new Date().toISOString()
          : undefined,
    });
  }

  private async nextStepSeq(
    tx: Prisma.TransactionClient,
    runId: string,
  ): Promise<number> {
    const last = await tx.runStep.findFirst({
      where: { runId },
      orderBy: { seq: 'desc' },
    });
    return last ? last.seq + 1 : 1;
  }

  private async nextSequence(
    tx: Prisma.TransactionClient,
    runId: string,
  ): Promise<number> {
    const last = await tx.runEvent.findFirst({
      where: { runId },
      orderBy: { sequence: 'desc' },
    });
    return last ? last.sequence + 1 : 0;
  }

  private async appendEvent(
    tx: Prisma.TransactionClient,
    runId: string,
    event: RunEvent,
  ): Promise<void> {
    const parsed = runEventSchema.parse(event);
    await tx.runEvent.create({
      data: {
        id: parsed.id,
        runId,
        sequence: parsed.sequence,
        type: parsed.type,
        payload: parsed as Prisma.InputJsonValue,
        occurredAt: new Date(parsed.occurredAt),
      },
    });
  }
}

/** priority 字符串 → outbox priorityRank（0=critical 最先取件，2=background 最后）。 */
function priorityRankOf(priority: string): number {
  if (priority === 'critical') return 0;
  if (priority === 'background') return 2;
  return 1;
}
