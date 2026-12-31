import { isRunInquiryTool, parseStoredRunInquiry } from '../run/run-inquiry';
import type { AttachmentRef, ReasoningEffort, TodoMeasurementRecord } from '@ocean/contracts';
import { Inject, Injectable, Optional } from '@nestjs/common';
import type { AuditService } from '../audit/audit.service';
import { ConfigService } from '@nestjs/config';
import type { UIMessageChunk } from 'ai';
import { RunService } from '../run/run.service';
import { setTimeout as delay } from 'node:timers/promises';
import { preciseAllowRulePattern, type SpeechTextSource } from '@ocean/core';
import { isLifeForcedConfirmationRuleId } from '../olo/olo-life-policy';

const RUN_POLL_MS = 150;
const RUN_TIMEOUT_MS = 5 * 60 * 1000;
const TERMINAL_RUN_STATUSES = new Set(['succeeded', 'failed', 'cancelled']);

/** 把 messages 序列化为 Run 的单 prompt（已保存会话的分支历史由 Worker 单独恢复）。 */
function buildRunPrompt(
  messages: any[],
  ctx: {
    userMessage?: string;
    search?: boolean;
    knowledge?: boolean;
  },
  modelId?: string,
): string {
  const parts: string[] = [];
  for (const msg of messages ?? []) {
    const role = msg.role ?? 'user';
    const content = Array.isArray(msg.content)
      ? msg.content
          .map((c: any) => (typeof c === 'string' ? c : (c?.text ?? '')))
          .join('\n')
      : typeof msg.content === 'string'
        ? msg.content
        : (msg.parts ?? [])
            .filter(
              (part: any) =>
                part.type === 'text' && typeof part.text === 'string',
            )
            .map((part: any) => part.text)
            .join('\n');
    if (content) parts.push(`${role}: ${content}`);
  }
  if (ctx.userMessage && !parts.some((p) => p.includes(ctx.userMessage!))) {
    parts.push(`user: ${ctx.userMessage}`);
  }
  const flags: string[] = [];
  // Issue 11: state the web toggle explicitly either way, matching
  // the tool surface (off removes web tools) and the local prompt.
  if (ctx.search === true) flags.push('search: on');
  else if (ctx.search === false) flags.push('search: off');
  // Knowledge is a tool now (rag_search in the tool surface when the
  // toggle is on), not a prompt text marker.
  if (modelId) flags.push(`model: ${modelId}`);
  if (flags.length) parts.push(`[context] ${flags.join(' | ')}`);
  return parts.join('\n');
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

@Injectable()
export class ChatService {
  constructor(
    _configService: ConfigService,
    private runService: RunService,
    @Optional() @Inject('AUDIT_SERVICE') private audit?: AuditService,
  ) {}

  getPendingChatInteraction(sessionId: string, userId: string, userMessageIds: string[]) {
    return this.runService.getPendingChatInteraction(sessionId, userId, userMessageIds);
  }

  getSessionTokenUsage(sessionId: string, userId: string, modelId: string | undefined, branchUserIds: string[]) {
    return this.runService.getSessionTokenUsage(sessionId, userId, modelId, branchUserIds);
  }

  getSessionTodo(sessionId: string, userId: string) {
    return this.runService.getSessionTodo(sessionId, userId);
  }

  confirmSessionTodoStep(sessionId: string, userId: string, stepId: string) {
    return this.runService.confirmSessionTodoStep(sessionId, userId, stepId);
  }

  recordTodoMeasurement(sessionId: string, userId: string, record?: TodoMeasurementRecord) {
    return this.runService.recordTodoMeasurement(sessionId, userId, record);
  }

  /** Read only the same public answer events used by runChatStream. Validate
   * ownership before opening any paid socket. Stopping speech never cancels Run. */
  async openRunSpeechText(runId: string, userId: string): Promise<SpeechTextSource> {
    await this.runService.getStatus(runId, userId);
    const runs = this.runService;
    return async function* (signal) {
      let after = -1;
      while (!signal.aborted) {
        const status = await runs.getStatus(runId, userId);
        signal.throwIfAborted();
        const events = await runs.listEvents(runId, userId, after);
        signal.throwIfAborted();
        for (const event of events) {
          signal.throwIfAborted();
          if (event.sequence <= after) continue;
          after = event.sequence;
          if (event.type === 'run.output_delta') yield event.delta;
          else if (event.type === 'run.failed' || (event.type === 'run.status_changed' &&
              (event.status === 'failed' || event.status === 'cancelled'))) throw new Error('Run speech source failed.');
        }
        if (status === 'succeeded') return;
        if (status === 'failed' || status === 'cancelled') throw new Error('Run speech source failed.');
        await delay(RUN_POLL_MS, undefined, { signal });
      }
      signal.throwIfAborted();
    };
  }

  /** Compatibility query for older callers; the HTTP Chat ingress always uses Run. */
  isRunMode(): boolean {
    return true;
  }

  /**
   * Run 驱动聊天：订阅 Run 事件并转换为标准 UI message chunks。
   */
  async runChatStream(
    messages: any[],
    ctx: {
      interactionMode?: 'manual' | 'auto' | 'bypass';
      autoEscalation?: boolean;
      /** A5 memory synthesis stamped by the controller. */
      memoryEnabled?: boolean;
      incognito?: boolean;
      planOnly?: boolean;
      reviewBeforeExecution?: boolean;
      userId: string;
      dbId?: string;
      userMessage?: string;
      skillIds?: string[];
      /** Attachment refs only (no bytes); Worker resolves them (A1). */
      attachments?: AttachmentRef[];
      search?: boolean;
      knowledge?: boolean;
      spaceId?: string;
    },
    modelId: string | undefined,
    sessionId: string | undefined,
    onChunk: (chunk: UIMessageChunk) => void,
    reasoningEffort?: ReasoningEffort,
    history?: { userMessageId: string; messages: { id: string; parentId?: string | null; role: string; text: string; runId?: string; attachments?: unknown }[] },
    nonInteractive?: boolean,
    signal?: AbortSignal,
    maxTurns?: number,
    systemPrompt?: string,
    appendSystemPrompt?: string,
    toolNames?: string[],
    sdkApproval = false,
  ): Promise<string> {
    signal?.throwIfAborted();
    const input = buildRunPrompt(messages, ctx, modelId);
    const selectedSkillRefs = ctx.skillIds?.filter(ref => ref !== 'clear' && ref !== 'prompt');
    // Phase 6 6b：Run 归属当前 Space（由 controller 按会话归属/body 解析，默认 work）。
    // Run 链路以 DB 用户标识（dbId）为归属：membership/space 校验存的是 dbId，
    // 不能使用工号 workId（否则 User W1 has no access）。
    const userId = ctx.dbId ?? ctx.userId;
    const spaceId = ctx.spaceId ?? 'work';
    const snapshot = await this.runService.create(userId, {
      space: { id: spaceId, type: 'work' },
      input,
      priority: 'interactive',
      metadata: { sessionId, modelId, ...(ctx.planOnly && { planOnly: true }),
        ...(ctx.reviewBeforeExecution && !ctx.planOnly && { reviewBeforeExecution: true }),
        ...(ctx.autoEscalation !== undefined && { autoEscalation: ctx.autoEscalation }),
        ...(ctx.memoryEnabled !== undefined && { memoryEnabled: ctx.memoryEnabled }),
        ...(ctx.incognito && { incognito: true }), ...(selectedSkillRefs?.length && { selectedSkillRefs }), ...(ctx.attachments?.length && { attachments: ctx.attachments }), ...(sdkApproval && { sdkApproval: true }), ...(toolNames !== undefined && { toolNames }), ...(nonInteractive && { nonInteractive: true }), ...(maxTurns !== undefined && { maxTurns }), ...(systemPrompt !== undefined && { systemPrompt }), ...(appendSystemPrompt !== undefined && { appendSystemPrompt }), ...(history && { chatHistory: history.messages, chatUserMessageId: history.userMessageId }), ...(reasoningEffort && { reasoningEffort }) },
    });
    const runId = snapshot.run.id;
    let after = snapshot.events.at(-1)?.sequence ?? -1;
    const deadline = Date.now() + RUN_TIMEOUT_MS;
    let output = '';
    let textStarted = false;
    const toolCalls = new Map<string, { name: string; input: unknown }>();
    let approvalPending = false;
    let inquiryPending = false;
    // Unified entry: the main model escalates chat to a work task by
    // calling a tool. First non-inquiry tool request is the escalation
    // moment: record it for shadow observation and tell the UI.
    let escalated = false;
    onChunk({ type: 'start' });

    const endText = () => {
      if (textStarted) {
        onChunk({ type: 'text-end', id: 'run-output' });
        textStarted = false;
      }
    };

    while (Date.now() < deadline) {
      if (signal?.aborted) {
        await this.runService.cancel(runId, userId);
        signal.throwIfAborted();
      }
      const events = await this.runService.listEvents(runId, userId, after);
      for (const event of events) {
        after = Math.max(after, event.sequence);
        if (event.type === 'run.status_changed' && approvalPending && event.status !== 'waiting_for_approval') {
          approvalPending = false;
          onChunk({ type: 'data-run-approval', transient: true, data: null });
        }
        if (inquiryPending && (event.type === 'run.failed' ||
            (event.type === 'run.status_changed' && event.status !== 'waiting_for_input'))) {
          inquiryPending = false;
          onChunk({ type: 'data-run-inquiry', transient: true, data: null });
        }
        if (event.type === 'run.output_delta') {
          output += event.delta;
          if (!textStarted) {
            onChunk({ type: 'text-start', id: 'run-output' });
            textStarted = true;
          }
          onChunk({
            type: 'text-delta',
            id: 'run-output',
            delta: event.delta,
          });
        } else if (event.type === 'tool.requested') {
          toolCalls.set(event.toolCall.id, event.toolCall);
          // Memory write-back is not a work escalation (A5).
          if (!escalated && ctx.autoEscalation !== false && !isRunInquiryTool(event.toolCall.name)
              && event.toolCall.name !== 'memory') {
            escalated = true;
            onChunk({ type: 'data-conversation-escalation', transient: true, data: {
              kind: 'escalate', from: 'chat', to: 'work', trigger: 'model',
              sessionId: sessionId ?? null, runId, toolName: event.toolCall.name,
            } });
            if (this.audit) {
              void this.audit.recordEscalation(userId, spaceId, {
                kind: 'escalate', from: 'chat', to: 'work', trigger: 'model',
                sessionId: sessionId ?? null, runId, toolName: event.toolCall.name,
              }).catch(() => undefined);
            }
          }
          if (nonInteractive) onChunk({ type: 'data-ocean-tool', data: {
            type: 'tool_call', name: event.toolCall.name, input: event.toolCall.input,
          } });
          if (isRunInquiryTool(event.toolCall.name)) {
            const inquiry = parseStoredRunInquiry(event.toolCall.name, event.toolCall.input);
            if (inquiry.success) {
              endText();
              inquiryPending = true;
              onChunk({ type: 'data-run-inquiry', transient: true,
                data: { runId, toolCallId: event.toolCall.id, ...inquiry.data,
                  ...(event.toolCall.name === 'ExitPlanMode' && {interactionMode:ctx.interactionMode ?? 'manual'}) } });
            }
          }
        } else if (event.type === 'tool.completed') {
          const call = toolCalls.get(event.toolCallId);
          if (call && nonInteractive) onChunk({ type: 'data-ocean-tool', data: {
            type: 'tool_result', name: call.name, result: event.result,
          } });
          // Visible write-back notice (issue 5): automatic memory
          // saves/forgets surface in the chat instead of only being
          // discoverable later in the management tab. No content is
          // echoed — the notice says it happened, settings show what.
          if (call?.name === 'memory' && event.result && typeof event.result === 'object') {
            const result = event.result as {
              saved?: unknown; forgotten?: unknown; sensitiveTopic?: unknown;
            };
            if (result.saved === true) {
              onChunk({ type: 'data-memory', data: {
                action: 'saved', runId, toolCallId: event.toolCallId,
                ...(result.sensitiveTopic === true
                  ? { sensitiveTopic: true } : {}),
              } });
            } else if (typeof result.forgotten === 'number' && result.forgotten > 0) {
              onChunk({ type: 'data-memory', data: {
                action: 'forgotten', count: result.forgotten, runId, toolCallId: event.toolCallId,
              } });
            }
          }
        } else if (event.type === 'approval.requested') {
          const call = toolCalls.get(event.approval.toolCallId);
          if (call && event.approval.status === 'pending') {
            endText();
            approvalPending = true;
            onChunk({
              type: 'data-run-approval', transient: true,
              data: { id: event.approval.id, runId, toolName: call.name, args: call.input,
                ...(isLifeForcedConfirmationRuleId(event.approval.ruleId)
                  ? { forcedConfirmation: event.approval.ruleId!.endsWith(':payment')
                    ? 'payment' as const : 'message' as const }
                  : preciseAllowRulePattern(call.name, call.input)
                    ? { rulePattern: preciseAllowRulePattern(call.name, call.input) } : {}),
                ...(event.approval.expiresAt ? { expiresAt: Date.parse(event.approval.expiresAt) } : {}),
                ...(sdkApproval && { toolCallId: event.approval.toolCallId }) },
            });
          }
        } else if (event.type === 'artifact.created') {
          onChunk({
            type: 'data-artifact',
            data: {
              runId: event.runId,
              artifactId: event.artifact?.id,
              name: event.artifact?.name,
              uri: event.artifact?.uri,
              contentType: event.artifact?.contentType,
            },
          });
        } else if (event.type === 'run.failed') {
          if (approvalPending) onChunk({ type: 'data-run-approval', transient: true, data: null });
          endText();
          onChunk({ type: 'error', errorText: event.message });
          onChunk({ type: 'finish', finishReason: 'error' });
          return output;
        } else if (
          event.type === 'run.status_changed' &&
          TERMINAL_RUN_STATUSES.has(event.status)
        ) {
          endText();
          if (event.status === 'failed') {
            onChunk({
              type: 'error',
              errorText: 'Run failed. See gateway logs for details.',
            });
          }
          onChunk({
            type: 'finish',
            finishReason:
              event.status === 'failed'
                ? 'error'
                : event.status === 'cancelled'
                  ? 'interrupted'
                  : 'stop',
          });
          return output;
        }
      }
      if (events.length === 0) await sleep(RUN_POLL_MS);
    }
    if (nonInteractive) await this.runService.cancel(runId, userId);
    endText();
    if (approvalPending) onChunk({ type: 'data-run-approval', transient: true, data: null });
    if (inquiryPending) onChunk({ type: 'data-run-inquiry', transient: true, data: null });
    onChunk({
      type: 'error',
      errorText: `Run timed out. Check /api/runs/${runId} for details.`,
    });
    onChunk({ type: 'finish', finishReason: 'error' });
    return output;
  }

  /**
   * 非流式 Run 执行（IM/CLI 等同步渠道）：创建 run → 轮询事件至终态 → 拼接文本。
   * 失败时返回以 "Run failed:" 开头的文本，由调用方原样回给渠道。
   */
  async runToText(
    userId: string,
    input: string,
    opts: { spaceId?: string; source?: string } = {},
  ): Promise<string> {
    const snapshot = await this.runService.create(userId, {
      space: { id: opts.spaceId ?? 'work', type: 'work' },
      input,
      priority: 'interactive',
      metadata: { source: opts.source ?? 'im' },
    });
    const runId = snapshot.run.id;
    let after = snapshot.events.at(-1)?.sequence ?? -1;
    let output = '';
    const deadline = Date.now() + RUN_TIMEOUT_MS;
    while (Date.now() < deadline) {
      const events = await this.runService.listEvents(runId, userId, after);
      for (const event of events) {
        after = Math.max(after, event.sequence);
        if (event.type === 'run.output_delta') {
          output += event.delta;
        } else if (event.type === 'run.failed') {
          return `Run failed: ${event.message}`;
        } else if (
          event.type === 'run.status_changed' &&
          TERMINAL_RUN_STATUSES.has(event.status)
        ) {
          return event.status === 'failed'
            ? `Run failed: ${(event as { message?: string }).message ?? 'see gateway logs'}`
            : output;
        }
      }
      if (events.length === 0) await sleep(RUN_POLL_MS);
    }
    return output || 'Run timeout: check /api/runs for details';
  }
}
