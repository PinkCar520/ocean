import { recordSkillActivation } from './observability/agentTrace.js';
import { AgentRuntime } from './agent-runtime.js';
import { skillScopesAllowTool, skillRequiresToolApproval, skillPermissionContextDigest, skillCommandRulesMatch } from './skills-runtime.js';
import { ExplicitToolDenial, InvalidToolInput, PolicyToolDenial, ToolRuntime, type ToolAuthorization, type ToolDescriptor, type SkillActivationApproval } from './tool-runtime.js';
import { countInlineModelTurns, hasModelTurnBudget, type RuntimeEventStore, type RuntimeHost, type RuntimeSnapshot, type ToolInvocation } from './runtime-contract.js';
import { createHash, randomUUID } from 'node:crypto';

/** Opaque provider content kept separately from executable tool decisions.
 * Preserve Anthropic signed/redacted blocks verbatim, including block order. */
type AnthropicContinuationBlock =
  | { type: 'text'; text: string }
  | { type: 'thinking'; text: string; signature: string }
  | { type: 'redacted_thinking'; data: string };
type ProviderContinuation = {
  /** SDK response identity is diagnostic, never an execution authority. */
  providerMessageId?: string;
  deepseekReasoning?: string;
  anthropicContent?: readonly AnthropicContinuationBlock[];
};
export type AgentModelDecision =
  | ({ kind: 'complete'; text: string } & ProviderContinuation)
  | ({ kind: 'tools'; calls: readonly { id: string; name: string; input: unknown }[]; text?: string } & ProviderContinuation);
/** A model-facing restriction derived from durable Runtime state, never authorization. */
export interface AgentModelRequestPolicy {
  skillToolScopes: readonly (readonly string[] | null)[];
}
export interface AgentModelPort<Message> {
  next(messages: readonly Message[], signal?: AbortSignal, policy?: AgentModelRequestPolicy): Promise<AgentModelDecision>;
}
export interface AgentTranscriptPort<Message> {
  load(sessionId: string): Promise<readonly Message[]>;
  append(sessionId: string, expectedLength: number, messages: readonly Message[]): Promise<void>;
  /** Optional host CAS: store the final transcript entry and the verified Run receipt together. */
  commitStopFeedback?(sessionId: string, runId: string, previous: readonly Message[],
    messages: readonly Message[], runtimeRevision: number): Promise<void>;
  commitFinal?(sessionId: string, runId: string, previous: readonly Message[],
    messages: readonly Message[], checks: readonly string[], runtimeRevision: number): Promise<void>;
}
export interface AgentCompletionPort<Message> {
  verify(messages: readonly Message[], text: string): Promise<readonly string[]>;
  /** Optional host-provided feedback for a rejected Stop hook; bounded by maxSteps. */
  onIncomplete?(text: string): Promise<Message | undefined>;
}
export interface AgentExecutionPorts<Message> {
  events: RuntimeEventStore;
  host: RuntimeHost;
  model: AgentModelPort<Message>;
  /** Context adapter may compact or retrieve history without mutating transcript. */
  prepareContext?(messages: readonly Message[], signal?: AbortSignal): Promise<readonly Message[]>;
  transcript: AgentTranscriptPort<Message>;
  /** Host must reconcile persisted tool events against transcript and journal before resume. */
  reconcileRecovery?(sessionId: string, runId: string, events: readonly import('./runtime-contract.js').RuntimeEvent[]): Promise<void>;
  /** Durable host reconciliation proving Tool Journal and transcript cover every settled invocation. */
  verifyToolJournal?(sessionId: string, runId: string, events: readonly import('./runtime-contract.js').RuntimeEvent[]): Promise<boolean>;
  /** Hosts must certify transcript consistency before a model-only recovery. */
  verifyTranscript?(sessionId: string, runId: string, events: readonly import('./runtime-contract.js').RuntimeEvent[]): Promise<boolean>;
  authorization: ToolAuthorization;
  /** Host opt-in for durable, model-visible no-effect policy refusals. */
  reportPolicyDenials?: boolean;
  resolveTool(name: string): ToolDescriptor | undefined;
  /** Observational callbacks never authorize or execute tools. */
  onToolCall?(name: string, input: unknown, toolCallId: string): void;
  onToolResult?(name: string, result: unknown, toolCallId: string): void;
  /** Message lifecycle observers are read-only and cannot affect execution. */
  onModelDecision?(decision: AgentModelDecision): void;
  onTranscript?(messages: readonly Message[]): void;
  toMessage(decision: AgentModelDecision, result?: unknown): Message;
  /** Adapters with structured tool-call/result pairs may emit multiple messages. */
  toMessages?(decision: AgentModelDecision, result?: unknown, group?: { id: string; index: number; size: number }): readonly Message[];
  /** Host restores previously activated skills from durable Session evidence.
   * Recovered transcript-only scopes never confer command authorization.
   */
  restoreSkills?(sessionId: string): Promise<readonly { id: string; source: 'plugin' | 'user' | 'project'; allowedTools?: readonly string[]; revision?: string; requiresApproval?: readonly string[] }[]>;
  /** Skill host identifies a successful activation; Core separately binds Host authorization. */
  activatedSkill?(toolName: string, result: unknown): { id: string; source: 'plugin' | 'user' | 'project'; allowedTools?: readonly string[]; revision?: string; requiresApproval?: readonly string[] } | undefined;
  completion: AgentCompletionPort<Message>;
}
export interface AgentExecutionResult {
  text: string;
  snapshot: RuntimeSnapshot;
}
/**
 * Portable Agent execution loop. A host supplies model, storage and tools;
 * the core owns state transitions, write-ahead tool claims and completion.
 */
/**
 * A durable host may need to yield after a model decision while an external
 * worker executes tools. The same decision validation is shared with the
 * synchronous CLI loop, so both hosts reject malformed tool batches alike.
 */
/** Provider terminal status is not a substitute for a valid model decision.
 * Reference query.ts treats actual tool blocks as the continuation signal,
 * but output truncation and explicit errors cannot complete a Run. */
export class IncompleteModelResponseError extends Error {
  constructor(readonly finishReason: string) {
    super('Model response incomplete (finishReason: ' + finishReason + ')');
    this.name = 'IncompleteModelResponseError';
  }
}
export function assertModelResponseComplete(finishReason: string | undefined, toolCount: number): void {
  if (finishReason === 'stop' || (finishReason === 'tool-calls' && toolCount > 0)) return;
  throw new IncompleteModelResponseError(finishReason ?? 'missing');
}

export function validateAgentModelDecision(decision: AgentModelDecision): AgentModelDecision {
  if (!decision || (decision.kind !== 'complete' && decision.kind !== 'tools'))
    throw new Error('Model returned an invalid decision kind');
  if (decision.providerMessageId !== undefined && (typeof decision.providerMessageId !== 'string' ||
      !decision.providerMessageId.trim() || decision.providerMessageId.length > 256 || /[\x00-\x1f\x7f]/.test(decision.providerMessageId)))
    throw new Error('Invalid provider message identity');
  if (decision.deepseekReasoning !== undefined && typeof decision.deepseekReasoning !== 'string')
    throw new Error('Invalid provider reasoning continuation');
  if (decision.anthropicContent !== undefined) {
    const blocks = decision.anthropicContent;
    const validString = (value: unknown) => typeof value === 'string' && value.length > 0;
    if (decision.deepseekReasoning !== undefined || !Array.isArray(blocks) || !blocks.length ||
        blocks.length > 4096 || blocks.some(block => !block || (block.type === 'text' ? typeof block.text !== 'string'
          : block.type === 'thinking' ? typeof block.text !== 'string' || !validString(block.signature)
          : block.type === 'redacted_thinking' ? !validString(block.data) : true)) ||
        JSON.stringify(blocks).length > 8 * 1024 * 1024 ||
        blocks.filter(block => block.type === 'text').map(block => block.text).join('') !== (decision.text ?? ''))
      throw new Error('Invalid Anthropic provider continuation');
  }
  if (decision.kind === 'complete') {
    if (typeof decision.text !== 'string') throw new Error('Model returned invalid completion text');
    return decision;
  }
  if (!Array.isArray(decision.calls) || !decision.calls.length)
    throw new Error('Model returned an empty tool batch');
  const ids = new Set<string>();
  for (const call of decision.calls) {
    if (typeof call.id !== 'string' || !call.id.trim() ||
        typeof call.name !== 'string' || !call.name.trim() || ids.has(call.id))
      throw new Error('Model returned invalid or duplicate tool invocation');
    // A model decision must be replayable after a process restart. Reject
    // non-JSON inputs before either host persists or dispatches side effects.
    let encoded: string | undefined;
    try { encoded = JSON.stringify(call.input); } catch { /* cyclic input */ }
    if (encoded === undefined) throw new Error('Model returned non-serializable tool input');
    if (encoded.length > 4 * 1024 * 1024)
      throw new Error('Model returned oversized durable tool input');
    // JSON.stringify silently rewrites NaN/Infinity to null and drops
    // undefined/functions/symbols. Durable replay must not change tool args.
    const stack: unknown[] = [call.input];
    const visited = new Set<object>();
    while (stack.length) {
      const value = stack.pop();
      if (typeof value === 'number' && !Number.isFinite(value))
        throw new Error('Model returned non-serializable tool input');
      if (value === undefined || typeof value === 'function' || typeof value === 'symbol' ||
          typeof value === 'bigint')
        throw new Error('Model returned non-serializable tool input');
      if (value && typeof value === 'object') {
        if (visited.has(value)) continue;
        visited.add(value);
        if (Array.isArray(value)) stack.push(...value);
        else {
          const proto = Object.getPrototypeOf(value);
          if (proto !== Object.prototype && proto !== null)
            throw new Error('Model returned non-JSON tool input');
          stack.push(...Object.values(value));
        }
      }
    }
    ids.add(call.id);
  }
  return decision;
}

/**
 * Durable hosts use the same model-batch identity and ordering contract as
 * the in-process Engine. A settled sibling may never be scheduled twice.
 * An unresolved earlier invocation blocks all later side effects.
 */
export function nextDurableToolCall(
  calls: readonly { id: string; name: string; input: unknown }[],
  settledOrClaimedIds: ReadonlySet<string>,
  hasUnresolvedInvocation: boolean,
): { id: string; name: string; input: unknown } | undefined {
  validateAgentModelDecision({ kind: 'tools', calls });
  if (hasUnresolvedInvocation)
    throw new Error('Durable tool batch has an unresolved earlier invocation; reconciliation required');
  // A durable sequential batch may only claim a prefix. A later claimed
  // sibling with an earlier missing claim means the journal is inconsistent;
  // never replay the earlier tool or skip over the missing effect.
  let seenMissing = false;
  for (const call of calls) {
    if (!settledOrClaimedIds.has(call.id)) seenMissing = true;
    else if (seenMissing)
      throw new Error('Non-contiguous durable tool claims require journal reconciliation');
  }
  const knownIds = new Set(calls.map(call => call.id));
  if ([...settledOrClaimedIds].some(id => !knownIds.has(id)))
    throw new Error('Durable tool claim is absent from the model decision');
  return calls.find(call => !settledOrClaimedIds.has(call.id));
}

/**
 * Shared execution protocol for inline and queue-backed hosts.
 * Claims must form a contiguous prefix; an unresolved claim blocks dispatch.
 * A host persists the proposal before executing the returned call.
 */
export type AgentExecutionDirective =
  | { kind: 'complete'; text: string }
  | { kind: 'dispatch'; call: { id: string; name: string; input: unknown }; text?: string }
  | { kind: 'awaiting_results' };

export function nextAgentExecutionDirective(
  decision: AgentModelDecision,
  state: { claimedIds?: ReadonlySet<string>; unresolved?: boolean } = {},
): AgentExecutionDirective {
  validateAgentModelDecision(decision);
  if (decision.kind === 'complete') {
    if (state.unresolved || state.claimedIds?.size)
      throw new Error('Cannot complete while tool claims remain unresolved');
    return { kind: 'complete', text: decision.text };
  }
  const call = nextDurableToolCall(decision.calls, state.claimedIds ?? new Set<string>(), state.unresolved ?? false);
  return call ? { kind: 'dispatch', call, text: decision.text } : { kind: 'awaiting_results' };
}

/**
 * The queue-backed host cannot advance the model or the next sibling while
 * a previous tool claim or outbox delivery is still in flight.
 * In-process hosts use the same sequential dispatch contract, but settle
 * each invocation before requesting the next directive.
 */
export function planAgentExecutionResume(
  decision: AgentModelDecision,
  claimedIds: ReadonlySet<string>,
  inFlight: { unfinishedTool: boolean; pendingDeliveryIds: readonly string[] },
): AgentExecutionDirective | { kind: 'wait_for_host' } {
  validateAgentModelDecision(decision);
  if (decision.kind === 'complete') {
    if (inFlight.pendingDeliveryIds.length)
      throw new Error('Pending delivery has no model tool decision; journal reconciliation required');
    if (inFlight.unfinishedTool)
      return { kind: 'wait_for_host' };
    return nextAgentExecutionDirective(decision, { claimedIds });
  }
  const known = new Set(decision.calls.map(call => call.id));
  if (inFlight.pendingDeliveryIds.some(id => !known.has(id)))
    throw new Error('Pending delivery absent from model decision; reconciliation required');
  // Check journal ordering even when blocked by a pending delivery.
  nextDurableToolCall(decision.calls, claimedIds, false);
  if (inFlight.unfinishedTool || inFlight.pendingDeliveryIds.length)
    return { kind: 'wait_for_host' };
  return nextAgentExecutionDirective(decision, { claimedIds });
}

/**
 * A single scheduling contract for both the initial model decision and
 * subsequent queue-backed resumptions. The host persists the entire model
 * decision before enqueueing the returned invocation.
 */
export function planDurableModelDecision(
  decision: AgentModelDecision,
  claimedIds: ReadonlySet<string> = new Set<string>(),
  hasUnresolvedInvocation = false,
): { kind: 'complete'; text: string } | { kind: 'dispatch'; call: { id: string; name: string; input: unknown }; text?: string } | { kind: 'awaiting_results' } {
  return nextAgentExecutionDirective(decision, { claimedIds, unresolved: hasUnresolvedInvocation });
}

/**
 * Completion and failure are Core decisions; hosts only persist the chosen
 * transition and implement their own Stop hook / retry transport.
 */
export type AgentTerminalDirective =
  | { kind: 'commit_completion' }
  | { kind: 'continue_model'; feedback: string }
  | { kind: 'reject_completion' };

export function planAgentCompletion(
  verification: { accepted: boolean; feedback?: string },
): AgentTerminalDirective {
  if (verification.accepted) return { kind: 'commit_completion' };
  if (typeof verification.feedback === 'string' && verification.feedback.trim())
    return { kind: 'continue_model', feedback: verification.feedback };
  return { kind: 'reject_completion' };
}

export type AgentFailureDirective =
  | { kind: 'retry'; state: 'queued' }
  | { kind: 'terminate'; state: 'failed' };

export function planAgentFailure(retryable: boolean): AgentFailureDirective {
  return retryable ? { kind: 'retry', state: 'queued' } : { kind: 'terminate', state: 'failed' };
}

/**
 * Host-neutral driver for a model turn. Both inline and durable workers call
 * this before any transcript mutation, RunStep or Outbox side effect.
 */
/** The model-turn scheduling gate is owned by Core, not by a queue host.
 * Hosts supply journal evidence and perform only the resulting I/O.
 */
export interface AgentTurnReadiness {
  cancelled: boolean;
  pendingDeliveryIds: readonly string[];
  unfinishedTool: boolean;
  modelDecision?: AgentModelDecision;
  claimedIds?: ReadonlySet<string>;
}
export type AgentTurnPlan =
  | { kind: 'cancel' }
  | { kind: 'wait_for_host' }
  | { kind: 'call_model' }
  | AgentExecutionDirective;

export function planAgentTurn(readiness: AgentTurnReadiness): AgentTurnPlan {
  if (readiness.cancelled) return { kind: 'cancel' };
  if (!readiness.modelDecision) {
    if (readiness.unfinishedTool || readiness.pendingDeliveryIds.length)
      return { kind: 'wait_for_host' };
    return { kind: 'call_model' };
  }
  return planAgentExecutionResume(
    readiness.modelDecision,
    readiness.claimedIds ?? new Set<string>(),
    { unfinishedTool: readiness.unfinishedTool, pendingDeliveryIds: readiness.pendingDeliveryIds },
  );
}

export class AgentExecutionDriver {
  planTurn(readiness: AgentTurnReadiness): AgentTurnPlan {
    return planAgentTurn(readiness);
  }
  decide(decision: AgentModelDecision): AgentExecutionDirective {
    return nextAgentExecutionDirective(decision);
  }

  resume(
    decision: AgentModelDecision,
    claimedIds: ReadonlySet<string>,
    inFlight: { unfinishedTool: boolean; pendingDeliveryIds: readonly string[] },
  ): AgentExecutionDirective | { kind: 'wait_for_host' } {
    return planAgentExecutionResume(decision, claimedIds, inFlight);
  }

  completion(accepted: boolean, feedback?: string): AgentTerminalDirective {
    return planAgentCompletion({ accepted, feedback });
  }

  failure(retryable: boolean): AgentFailureDirective {
    return planAgentFailure(retryable);
  }
}

export class AgentExecutionEngine<Message> {
  constructor(private readonly ports: AgentExecutionPorts<Message> | RuntimeEventStore) {}

  /** A queue-backed host uses the same Engine in durable execution segments.
   * The event store is normally scoped to the host's ownership-fenced transaction.
   */
  static durable<Message = never>(events: RuntimeEventStore): AgentExecutionEngine<Message> {
    return new AgentExecutionEngine<Message>(events);
  }

  static planDurableDecision(
    ...args: Parameters<typeof planDurableModelDecision>
  ): ReturnType<typeof planDurableModelDecision> {
    return planDurableModelDecision(...args);
  }

  private executionPorts(): AgentExecutionPorts<Message> {
    if (!('model' in this.ports)) throw new Error('Inline Agent execution requires model and transcript ports');
    return this.ports;
  }

  private durableRuntime(): AgentRuntime {
    if (!('read' in this.ports)) throw new Error('Durable Agent execution requires a transaction-scoped event store');
    return new AgentRuntime(this.ports, {
      execute: async () => { throw new Error('Durable tools must execute through the host Worker'); },
    });
  }

  private async durableSnapshot(runId: string): Promise<RuntimeSnapshot | undefined> {
    if (!('read' in this.ports)) throw new Error('Durable Agent execution requires a transaction-scoped event store');
    const events = await this.ports.read(runId);
    if (!events.length) return undefined;
    return this.durableRuntime().snapshot(runId);
  }

  /** Resolve the immutable Session identity for an existing durable Run.
   * A missing sessionId may be supplied for legacy runs, but a different
   * session must never take over the event stream.
   */
  async assertDurableSession(runId: string, sessionId: string): Promise<void> {
    if (!sessionId.trim()) throw new Error('Durable session identity is required');
    const snapshot = await this.durableSnapshot(runId);
    if (!snapshot) throw new Error('Durable runtime session not found');
    if (snapshot.sessionId !== sessionId)
      throw new Error('Durable runtime session identity mismatch');
  }

  /** Begin an initial or recovered model segment without replaying unsettled effects. */
  async startDurableModel(runId: string, sessionId?: string): Promise<RuntimeSnapshot> {
    const runtime = this.durableRuntime();
    let current = await this.durableSnapshot(runId);
    if (!current) current = await runtime.create(runId, sessionId || runId);
    if (sessionId && current.sessionId && current.sessionId !== sessionId)
      throw new Error('Durable runtime session identity mismatch');
    const captured = current;
    const unfinishedTool = Object.values(captured.pendingTools).some(value => value === 'prepared' || value === 'unknown');
    const pendingDeliveryIds = Object.keys(captured.queuedTools).filter(id => !Object.hasOwn(captured.pendingTools, id));
    const readiness = planAgentTurn({ cancelled: captured.state === 'cancelled', unfinishedTool, pendingDeliveryIds });
    if (readiness.kind === 'wait_for_host') {
      if (unfinishedTool) throw new Error('Durable recovery requires tool journal reconciliation; automatic replay prohibited');
      throw new Error('Durable queued tool has not executed; model replay prohibited');
    }

    if (current.state === 'executing_tools') {
      current = await runtime.transition(runId, 'persisting_results');
    } else if (current.state === 'calling_model' || current.state === 'validating_tools' ||
               current.state === 'awaiting_approval') {
      current = await runtime.markInterrupted(runId);
    }
    if (current.state === 'created' || current.state === 'persisting_results' || current.state === 'interrupted')
      current = await runtime.transition(runId, 'preparing_context');
    if (current.state !== 'preparing_context')
      throw new Error(`Durable cannot begin model call in state ${current.state}`);
    return runtime.transition(runId, 'calling_model');
  }

  /** Persist the complete model batch before any Worker side effect. */
  async queueDurableTools(
    runId: string,
    calls: readonly { id: string; name: string; input: unknown }[],
  ): Promise<RuntimeSnapshot> {
    const runtime = this.durableRuntime();
    const snapshot = await runtime.snapshot(runId);
    if (snapshot.state !== 'calling_model' || !calls.length)
      throw new Error('Durable queued tools must originate from a model call');
    await runtime.transition(runId, 'validating_tools');
    return runtime.proposeTools(runId, calls);
  }

  /** Suspend a single model inquiry without preparing an external effect.
   * The host atomically persists the pending interaction with this proposal. */
  async queueDurableInquiry(runId: string, call: { id: string; name: string; input: unknown }): Promise<RuntimeSnapshot> {
    await this.queueDurableTools(runId, [call]);
    return this.durableRuntime().transition(runId, 'awaiting_approval');
  }

  private async verifyDurableInquiry(runId: string, call: { id: string; name: string; input: unknown }): Promise<RuntimeSnapshot> {
    const snapshot = await this.durableRuntime().snapshot(runId);
    const proposed = snapshot.queuedTools[call.id];
    const serialized = JSON.stringify(call.input);
    if (snapshot.state !== 'awaiting_approval' || !proposed ||
        Object.hasOwn(snapshot.pendingTools, call.id) || proposed.toolName !== call.name ||
        serialized === undefined || proposed.inputDigest !== createHash('sha256').update(serialized).digest('hex'))
      throw new Error('Pending Core inquiry identity changed or was already consumed');
    return snapshot;
  }

  /** The host must validate the trusted user response and claim the pending
   * record in the same transaction. Never dispatch this invocation externally. */
  async settleDurableInquiry(runId: string, call: { id: string; name: string; input: unknown },
    response: unknown, cancelRun = false): Promise<RuntimeSnapshot> {
    await this.verifyDurableInquiry(runId, call);
    await this.prepareDurableTool(runId, call);
    const settled = await this.settleDurableTool(runId, call.id, 'succeeded', response, false);
    return cancelRun ? this.durableRuntime().transition(runId, 'cancelled') : settled;
  }

  /** Cancelling an unanswered interaction has no unknown external outcome. */
  async cancelPendingDurableInquiry(runId: string, call: { id: string; name: string; input: unknown }): Promise<RuntimeSnapshot> {
    await this.verifyDurableInquiry(runId, call);
    return this.durableRuntime().transition(runId, 'cancelled');
  }

  /** Claim exactly one already-proposed call in the Worker's fenced transaction. */
  async prepareDurableTool(
    runId: string,
    call: { id: string; name: string; input: unknown },
  ): Promise<RuntimeSnapshot> {
    const runtime = this.durableRuntime();
    let snapshot = await this.durableSnapshot(runId);
    if (!snapshot) {
      snapshot = await runtime.create(runId, runId);
      await runtime.transition(runId, 'preparing_context');
      await runtime.transition(runId, 'calling_model');
      snapshot = await runtime.transition(runId, 'validating_tools');
    }
    if (snapshot.pendingTools[call.id])
      throw new Error('Durable tool call already claimed; replay prohibited');
    const proposed = snapshot.queuedTools[call.id];
    if (Object.keys(snapshot.queuedTools).length && !proposed)
      throw new Error('Tool invocation is not the queued model proposal');
    if (proposed && proposed.toolName !== call.name)
      throw new Error('Queued tool name mismatch');
    if (snapshot.state === 'validating_tools' || snapshot.state === 'awaiting_approval')
      snapshot = await runtime.transition(runId, 'executing_tools');
    if (snapshot.state !== 'executing_tools')
      throw new Error('Durable tool claim has invalid runtime state');
    const serialized = JSON.stringify(call.input);
    if (serialized === undefined) throw new Error('Tool input is not serializable');
    const invocation: ToolInvocation = {
      id: call.id, runId, toolName: call.name, input: call.input,
      inputDigest: createHash('sha256').update(serialized).digest('hex'), host: 'remote',
    };
    return runtime.prepareTool(runId, invocation);
  }

  /** Settle a Worker result and resume only after every proposed sibling is durable. */
  async settleDurableTool(
    runId: string,
    invocationId: string,
    outcome: 'succeeded' | 'failed' | 'unknown',
    result: unknown,
    completed: boolean,
  ): Promise<RuntimeSnapshot> {
    const runtime = this.durableRuntime();
    const current = await runtime.snapshot(runId);
    if (current.state !== 'executing_tools' || current.pendingTools[invocationId] !== 'prepared')
      throw new Error('Durable tool execution has no matching persisted claim');
    const settled = await runtime.settlePreparedTool(runId, invocationId, outcome, result);
    if (Object.keys(settled.queuedTools).some(id => !Object.hasOwn(settled.pendingTools, id)) ||
        Object.values(settled.pendingTools).some(value => value === 'prepared' || value === 'unknown'))
      return settled;
    await runtime.transition(runId, 'persisting_results');
    if (completed) {
      await runtime.verifyCompletion(runId, ['Durable tool result committed to RunStep']);
      return runtime.transition(runId, 'completed');
    }
    return runtime.snapshot(runId);
  }

  async finishDurableModel(runId: string, verified: boolean): Promise<RuntimeSnapshot> {
    const runtime = this.durableRuntime();
    if (!verified) return runtime.transition(runId, 'persisting_results');
    await runtime.verifyCompletion(runId, ['Model response persisted and Stop hook accepted']);
    return runtime.transition(runId, 'completed');
  }

  async failDurableModel(runId: string, retryable: boolean): Promise<void> {
    const runtime = this.durableRuntime();
    const snapshot = await this.durableSnapshot(runId);
    if (!snapshot || ['completed', 'failed', 'cancelled'].includes(snapshot.state)) return;
    if (retryable) await runtime.markInterrupted(runId);
    else if (snapshot.state === 'created') {
      await runtime.markInterrupted(runId);
      await runtime.transition(runId, 'failed');
    } else await runtime.transition(runId, 'failed');
  }

  async resume(sessionId: string, runId: string, maxSteps?: number, signal?: AbortSignal): Promise<AgentExecutionResult> {
    return this.execute(sessionId, runId, maxSteps, signal, true);
  }

  async run(sessionId: string, runId: string, maxSteps = 30, signal?: AbortSignal): Promise<AgentExecutionResult> {
    return this.execute(sessionId, runId, maxSteps, signal, false);
  }

  private async execute(sessionId: string, runId: string, maxSteps: number | undefined, signal: AbortSignal | undefined, resume: boolean): Promise<AgentExecutionResult> {
    if (maxSteps !== undefined && (!Number.isSafeInteger(maxSteps) || maxSteps < 1)) throw new Error('Invalid agent step limit');
    const ports = this.executionPorts();
    const driver = new AgentExecutionDriver();
    const runtime = new AgentRuntime(ports.events, ports.host);
    const baseAuthorization = ports.authorization;
    const skillApprovalContext = async (): Promise<string | undefined> => {
      const activations = (await ports.events.read(runId)).filter(event => event.type === 'skill.activated');
      if (!activations.length) return undefined;
      // Include identity, source, revision and policy from durable activation events.
      return skillPermissionContextDigest(runId, activations.map(event => [
        event.skillId, event.source, event.skillRevision ?? null,
        event.allowedTools ?? null, event.requiresApproval ?? null, event.commandPolicyVersion ?? null, event.commandAuthorizationSource ?? null,
      ]));
    };
    // Separate legacy restrictions from authorized command-source allow rules.
    // A persisted authorization is valid only while the original live Host
    // policy version and explicit activation rule remain in force.
    const interactiveActivations = new Map<string, SkillActivationApproval>();
    const skillPermissionScopes = async (snapshot: RuntimeSnapshot) => {
      const restrictions: (readonly string[] | null)[] = [];
      const command: (readonly string[] | null)[] = [];
      for (const [id, scope] of Object.entries(snapshot.skillToolConstraints)) {
        const version = snapshot.skillCommandPolicyVersions?.[id];
        if (version === undefined) {
          restrictions.push(scope);
        } else {
          const current = snapshot.skillInteractiveCommandApprovals?.[id]
            ? await baseAuthorization.skillInteractivePolicyVersion?.(id)
            : await baseAuthorization.skillCommandPolicyVersion?.(id);
          if (current !== version)
            throw new Error('Skill command authorization changed; start a new Run.');
          if (baseAuthorization.verifySkillBinding) {
            const receipt = (await ports.events.read(runId)).slice().reverse().find(event =>
              event.type === 'skill.activated' && event.skillId === id);
            if (!receipt || receipt.type !== 'skill.activated' || !receipt.skillRevision ||
                !await baseAuthorization.verifySkillBinding({
                  id, source: receipt.source, revision: receipt.skillRevision,
                  allowedTools: receipt.allowedTools, requiresApproval: receipt.requiresApproval,
                })) throw new Error('Skill command binding changed; start a new Run.');
          }
          command.push(scope);
        }
      }
      return { restrictions, command };
    };
    // Ephemeral command grants belong to this execution only. Recovery and
    // new Runs require fresh approval, even if Skill activation is restored.
    const commandGrants = new Set<string>();
    let commandGrantEpoch: string | undefined;
    const commandGrantKey = async (context: import('./tool-runtime.js').ToolPolicyContext): Promise<string | undefined> => {
      if (!baseAuthorization.canReuseCommandGrant || !baseAuthorization.policyVersion) return undefined;
      const snapshot = await runtime.snapshot(runId);
      const activations = (await ports.events.read(runId)).filter(event => event.type === 'skill.activated');
      if (!activations.length || activations.some(event => !event.skillRevision)) return undefined;
      const skill = await skillApprovalContext();
      if (!skill) return undefined;
      const host = await baseAuthorization.policyVersion();
      const epoch = JSON.stringify([runId, skill, host]);
      if (commandGrantEpoch !== epoch) {
        commandGrants.clear();
        commandGrantEpoch = epoch;
      }
      if (!Object.values(snapshot.skillToolConstraints).some(scope => scope?.includes(context.toolName)) ||
          skillRequiresToolApproval([context.toolName], Object.values(snapshot.skillApprovalTools ?? {})) ||
          !await baseAuthorization.canReuseCommandGrant(context)) return undefined;
      return createHash('sha256').update(JSON.stringify([epoch, context.toolName, context.input])).digest('hex');
    };
    const tools = new ToolRuntime(ports.events, ports.host, {
      evaluate: async context => {
        const snapshot = await runtime.snapshot(runId);
        const scopes = await skillPermissionScopes(snapshot);
        if (!skillScopesAllowTool(context.toolName, scopes.restrictions)) return 'deny';
        const decision = await baseAuthorization.evaluate(context);
        if (decision === 'deny') return 'deny';
        if (skillRequiresToolApproval([context.toolName], Object.values(snapshot.skillApprovalTools ?? {}))) return 'ask';
        if (decision === 'ask') {
          if (scopes.command.length && (baseAuthorization.matchesSkillCommand
            ? await baseAuthorization.matchesSkillCommand(context, scopes.command)
            : skillCommandRulesMatch(context.toolName, scopes.command, context.input) &&
              await baseAuthorization.canReuseCommandGrant?.(context))) return 'allow';
          const key = await commandGrantKey(context);
          return key && commandGrants.has(key) ? 'allow' : 'ask';
        }
        return 'allow';
      },
      approve: baseAuthorization.approve
        ? async context => {
          const key = await commandGrantKey(context);
          const requested = context.toolName === 'activate_skill' && context.input && typeof context.input === 'object'
            ? (context.input as { skill_name?: unknown }).skill_name : undefined;
          const activation = typeof requested === 'string' ? await baseAuthorization.describeSkillActivation?.(requested) : undefined;
          const verdict = await baseAuthorization.approve!({
            ...context, skillApprovalContext: await skillApprovalContext(), commandGrantEligible: !!key,
            skillActivationApproval: activation,
          });
          if (verdict && typeof verdict === 'object' && verdict.kind === 'permission_update_allow') {
            // Session-wide updates are not available to a scoped Skill run.
            if (await skillApprovalContext()) return false;
            return verdict;
          }
          if (verdict && typeof verdict === 'object' && verdict.kind === 'skill_activation_allow') {
            if (!activation || activation.skillId !== requested ||
                await baseAuthorization.skillInteractivePolicyVersion?.(activation.skillId) !== activation.policyVersion ||
                JSON.stringify(await baseAuthorization.describeSkillActivation?.(activation.skillId)) !== JSON.stringify(activation)) return false;
            interactiveActivations.set(context.invocationId, activation);
            return true;
          }
          if (verdict && typeof verdict === 'object' && verdict.kind === 'command_allow') {
            // Never persist or broaden the grant. Recheck identity, exact
            // parameters and Host policy before accepting the approval.
            if (!key || key !== await commandGrantKey(context)) return false;
            commandGrants.add(key);
            return true;
          }
          return verdict;
        } : undefined,
      policyVersion: async context => {
        const host = await baseAuthorization.policyVersion?.(context);
        const snapshot = await runtime.snapshot(runId);
        return JSON.stringify({ host, skills: snapshot.skillToolConstraints, skillApprovals: snapshot.skillApprovalTools ?? {}, skillContext: await skillApprovalContext() });
      },
    }, ports.reportPolicyDenials);
    if (resume) {
      const events = await ports.events.read(runId);
      const snapshot = await runtime.snapshot(runId);
      if (snapshot.sessionId !== sessionId || snapshot.state !== 'interrupted') throw new Error('Run is not resumable for this session');
      // Transcript reconciliation is host-specific. Never resume a run with
      // recorded tool side effects until the host has verified its journal.
      if (Object.keys(snapshot.queuedTools).some(id => !Object.hasOwn(snapshot.pendingTools, id)))
        throw new Error('Unfinished model tool batch requires journal reconciliation before resume');
      if (events.some(event => event.type === 'tool.prepared')) {
        if (!ports.reconcileRecovery)
          throw new Error('Tool journal reconciliation required before resume');
        await ports.reconcileRecovery(sessionId, runId, events);
        // A host may repair the transcript, but unresolved tool effects must
        // never be retried by the model on the strength of a callback alone.
        const recovered = await runtime.snapshot(runId);
        if (Object.values(recovered.pendingTools).some(outcome => outcome === 'prepared' || outcome === 'unknown'))
          throw new Error('Unresolved tool effects require manual reconciliation');
        if (!ports.verifyToolJournal || !await ports.verifyToolJournal(sessionId, runId, await ports.events.read(runId)))
          throw new Error('Tool journal and transcript verification required before resume');
      } else if (!ports.verifyTranscript || !await ports.verifyTranscript(sessionId, runId, events)) {
        throw new Error('Transcript verification required before resume');
      }
      // A crash can land between a durable transcript update and activation,
      // or before restoring skills at the start of a fresh run. Keep any
      // constraints already recorded for this run.
      for (const skill of await ports.restoreSkills?.(sessionId) ?? []) {
        if (!snapshot.activeSkills.includes(skill.id)) {
          await runtime.activateSkill(runId, skill.id, skill.source, skill.allowedTools, skill.revision, skill.requiresApproval);
          recordSkillActivation('core', { runId, sessionId }, 'restored');
        }
      }
    } else {
      await runtime.create(runId, sessionId, maxSteps ?? 30);
      try {
        for (const skill of await ports.restoreSkills?.(sessionId) ?? []) {
          await runtime.activateSkill(runId, skill.id, skill.source, skill.allowedTools, skill.revision, skill.requiresApproval);
          recordSkillActivation('core', { runId, sessionId }, 'restored');
        }
      } catch (error) {
        await runtime.markInterrupted(runId);
        await runtime.transition(runId, 'failed');
        throw error;
      }
    }
    const history = await ports.events.read(runId);
    const initial = await runtime.snapshot(runId);
    // A resume cannot increase the original limit. Old streams have no
    // recorded limit: use the requested/default bound without inventing one.
    const limit = Math.min(initial.modelTurnLimit ?? (maxSteps ?? 30), maxSteps ?? initial.modelTurnLimit ?? 30);
    let messages = [...await ports.transcript.load(sessionId)];
    const publishTranscript = () => {
      try { if (ports.onTranscript) ports.onTranscript(structuredClone(messages)); } catch { /* display cannot affect execution */ }
    };
    publishTranscript();
    for (let step = countInlineModelTurns(history); hasModelTurnBudget(step, limit); step++) {
      if (signal?.aborted) {
        await runtime.transition(runId, 'cancelled');
        signal.throwIfAborted();
      }
      const beforeModel = await runtime.snapshot(runId);
      if (beforeModel.state === 'created' || beforeModel.state === 'persisting_results' || beforeModel.state === 'interrupted')
        await runtime.transition(runId, 'preparing_context');
      await runtime.transition(runId, 'calling_model');
      let decision: AgentModelDecision;
      try {
        const context = ports.prepareContext ? await ports.prepareContext(messages, signal) : messages;
        // Reload persisted activation scopes before each request, including recovery.
        // Dispatch still independently checks the current scope and live authorization.
        const modelSnapshot = await runtime.snapshot(runId);
        const skillToolScopes = (await skillPermissionScopes(modelSnapshot)).restrictions;
        signal?.throwIfAborted();
        const response = await ports.model.next(context, signal, { skillToolScopes });
        // Reference query.ts handles a streaming abort before Stop hooks or
        // further tool dispatch. A provider can resolve despite cancellation.
        signal?.throwIfAborted();
        decision = validateAgentModelDecision(response);
        try { if (ports.onModelDecision) ports.onModelDecision(structuredClone(decision)); } catch { /* display cannot affect execution */ }
      } catch (error) {
        await runtime.transition(runId, signal?.aborted ? 'cancelled' : 'failed');
        throw error;
      }
      if (decision.kind === 'complete') {
        let checks: readonly string[];
        let feedback: Awaited<ReturnType<NonNullable<typeof ports.completion.onIncomplete>>> | undefined;
        try {
          signal?.throwIfAborted();
          checks = await ports.completion.verify(messages, decision.text);
          signal?.throwIfAborted();
          if (!checks.length) {
            feedback = await ports.completion.onIncomplete?.(decision.text);
            signal?.throwIfAborted();
          }
        } catch (error) {
          await runtime.transition(runId, signal?.aborted ? 'cancelled' : 'failed');
          throw error;
        }
        if (!checks.length) {
          const completion = driver.completion(false, typeof feedback === 'string' ? feedback : feedback === undefined ? undefined : 'host-feedback');
          if (completion.kind === 'continue_model' && feedback !== undefined) {
            const assistant = ports.toMessages?.(decision) ?? [ports.toMessage(decision)];
            const batch = [...assistant, feedback];
            const revision = (await runtime.snapshot(runId)).revision;
            if (signal?.aborted) {
              await runtime.transition(runId, 'cancelled', revision);
              signal.throwIfAborted();
            }
            if (ports.transcript.commitStopFeedback) {
              // An error may follow a successful atomic append. Leave the
              // model revision available so the Host can prove the receipt.
              await ports.transcript.commitStopFeedback(sessionId, runId, messages, batch, revision);
            } else {
              try {
                await ports.transcript.append(sessionId, messages.length, batch);
              } catch (error) {
                await runtime.markInterrupted(runId);
                throw error;
              }
            }
            messages.push(...assistant, feedback);
            publishTranscript();
            await runtime.transition(runId, 'persisting_results', revision);
            continue;
          }
          await runtime.transition(runId, 'failed');
          throw new Error('Agent completion verification failed');
        }
        const next = ports.toMessages?.(decision) ?? [ports.toMessage(decision)];
        // The final response is only committed after host verification; if
        // transcript persistence fails, the run must remain recoverable.
        let finalRevision: number | undefined;
        if (ports.transcript.commitFinal) {
          // A failed return can follow a successful atomic append. Preserve
          // the runtime revision so the host can validate the durable receipt.
          finalRevision = (await runtime.snapshot(runId)).revision;
          if (signal?.aborted) {
            await runtime.transition(runId, 'cancelled', finalRevision);
            signal.throwIfAborted();
          }
          await ports.transcript.commitFinal(sessionId, runId, messages, next, checks, finalRevision);
        } else {
          if (signal?.aborted) {
            await runtime.transition(runId, 'cancelled');
            signal.throwIfAborted();
          }
          try {
            await ports.transcript.append(sessionId, messages.length, next);
          } catch (error) {
            await runtime.markInterrupted(runId);
            throw error;
          }
        }
        messages.push(...next);
        publishTranscript();
        await runtime.verifyCompletion(runId, checks, finalRevision);
        return { text: decision.text, snapshot: await runtime.transition(runId, 'completed',
          finalRevision === undefined ? undefined : finalRevision + 1) };
      }
      if (!decision.calls.length) {
        await runtime.transition(runId, 'failed');
        throw new Error('Model returned an empty tool batch');
      }
      await runtime.transition(runId, 'validating_tools');
      // An unknown tool name is a model-correctable proposal error, not a
      // run failure: settle it below as an input rejection tool result so
      // the model can continue with the tools actually provided.
      const prepared: Array<{ call: (typeof decision.calls)[number]; descriptor: ToolDescriptor | undefined }> =
        decision.calls.map(call => ({ call, descriptor: ports.resolveTool(call.name) }));
      // Persist all model-declared calls atomically, before the first host
      // effect; a partial batch must not silently disappear on recovery.
      try {
        await runtime.proposeTools(runId, prepared.map(({ call }) => call));
      } catch (error) {
        await runtime.transition(runId, 'failed');
        throw error;
      }
      await runtime.transition(runId, 'executing_tools');
      try {
        const claimed = new Set<string>();
        // One identity per validated model response, not one per tool effect.
        const messageGroup = prepared.length > 1 ? randomUUID() : undefined;
        for (let callIndex = 0; callIndex < prepared.length; callIndex++) {
          const directive = driver.resume(decision, claimed, { unfinishedTool: false, pendingDeliveryIds: [] });
          if (directive.kind !== 'dispatch')
            throw new Error('Shared execution protocol expected a tool dispatch');
          const { call } = directive;
          const descriptor = prepared[callIndex].descriptor;
          signal?.throwIfAborted();
          try { ports.onToolCall?.(call.name, call.input, call.id); } catch { /* telemetry cannot affect execution */ }
          const requestedSkill = call.name === 'activate_skill' && call.input && typeof call.input === 'object' &&
            typeof (call.input as Record<string, unknown>).skill_name === 'string'
            ? (call.input as { skill_name: string }).skill_name : undefined;
          const commandVersion = requestedSkill && await baseAuthorization.skillCommandPolicyVersion?.(requestedSkill);
          let result: unknown;
          let rejection: 'policy' | 'approval' | 'input' | undefined;
          try {
            if (!descriptor) {
              rejection = 'input';
              result = { error: `Unknown tool: ${call.name}. Use only tools provided in this run; do not retry this tool name.` };
            } else {
              result = await tools.invoke(runId, call.id, descriptor, call.input);
            }
          } catch (error) {
            signal?.throwIfAborted();
            if (error instanceof InvalidToolInput) rejection = 'input';
            else if (error instanceof ExplicitToolDenial) rejection = 'approval';
            else if (error instanceof PolicyToolDenial) rejection = 'policy';
            else throw error;
            result = { error: error.message };
          }
          try { ports.onToolResult?.(call.name, result, call.id); } catch { /* telemetry cannot affect execution */ }
          const activated = rejection ? undefined : ports.activatedSkill?.(call.name, result);
          const interactive = interactiveActivations.get(call.id);
          interactiveActivations.delete(call.id);
          if (interactive && (!activated || activated.id !== interactive.skillId || activated.revision !== interactive.revision ||
              JSON.stringify(activated.allowedTools) !== JSON.stringify(interactive.allowedTools) ||
              await baseAuthorization.skillInteractivePolicyVersion?.(interactive.skillId) !== interactive.policyVersion))
            throw new Error('Skill activation changed after approval; start a new Run.');
          const toolDecision: AgentModelDecision = {
            kind: 'tools', calls: [call],
            text: callIndex === 0 ? decision.text : undefined,
            ...(decision.providerMessageId !== undefined ? { providerMessageId: decision.providerMessageId } : {}),
            ...(callIndex === 0 && decision.deepseekReasoning !== undefined ? { deepseekReasoning: decision.deepseekReasoning } : {}),
            ...(callIndex === 0 && decision.anthropicContent !== undefined ? { anthropicContent: decision.anthropicContent } : {}),
          };
          const next = ports.toMessages?.(toolDecision, result, messageGroup === undefined ? undefined : {
            id: messageGroup, index: callIndex, size: prepared.length,
          }) ?? [ports.toMessage(toolDecision, result)];
          await ports.transcript.append(sessionId, messages.length, next);
          messages.push(...next);
          publishTranscript();
          if (rejection) {
            // Only settle a denied model proposal after the durable transcript
            // contains the error. No host execution or write journal is needed.
            const snapshot = await runtime.snapshot(runId);
            await ports.events.append(runId, snapshot.revision, [{
              type: 'tool.rejected', runId, at: new Date().toISOString(), invocationId: call.id,
              toolName: call.name, reason: rejection, transcriptRecorded: true,
            }]);
          }
          claimed.add(call.id);
          // An activated skill must only enter durable Runtime state after its
          // invocation/result pair is committed to the Session transcript.
          if (activated) {
            const authorized = activated.id === requestedSkill && activated.revision && commandVersion &&
              await baseAuthorization.skillCommandPolicyVersion?.(activated.id) === commandVersion
              ? commandVersion : undefined;
            await runtime.activateSkill(runId, activated.id, activated.source, activated.allowedTools, activated.revision, activated.requiresApproval,
              interactive?.policyVersion ?? authorized, interactive ? 'interactive' : undefined);
            recordSkillActivation('core', { runId, sessionId, invocationId: call.id }, 'invoked');
          }
        }
      } catch (error) {
        await runtime.transition(runId, signal?.aborted ? 'cancelled' : 'interrupted');
        throw error;
      }
      await runtime.transition(runId, 'persisting_results');
    }
    await runtime.transition(runId, 'failed');
    throw new Error('Agent execution exceeded maximum steps');
  }
}
