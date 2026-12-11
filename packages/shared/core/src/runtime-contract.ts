import { createHash } from 'node:crypto';

/** Host-independent execution contract for Ocean's local-first Agent Core. */
export const RUNTIME_STATES = [
  'created', 'preparing_context', 'calling_model', 'validating_tools',
  'awaiting_approval', 'executing_tools', 'persisting_results',
  'completed', 'failed', 'cancelled', 'interrupted',
] as const;
export type RuntimeState = (typeof RUNTIME_STATES)[number];
export interface RuntimeIdentity {
  sessionId: string;
  runId: string;
  /** A session may contain multiple runs, but each run has one stable identity. */
  stepId?: string;
}
export type RuntimeEvent = (
  | { type: 'run.created'; runId: string; at: string; sessionId?: string; modelTurnLimit?: number; schemaVersion?: 1 }
  | { type: 'run.transitioned'; runId: string; at: string; from: RuntimeState; to: RuntimeState }
  | { type: 'run.retry_after_reconciliation'; runId: string; at: string }
  | { type: 'tool.proposed'; runId: string; at: string; invocationId: string; toolName: string; inputDigest: string }
  | { type: 'tool.prepared'; runId: string; at: string; invocation: ToolInvocation }
  | { type: 'tool.settled'; runId: string; at: string; invocationId: string; outcome: 'succeeded' | 'failed' | 'unknown'; result?: unknown }
  | { type: 'tool.reconciled'; runId: string; at: string; invocationId: string; outcome: 'succeeded' | 'failed'; result?: unknown }
  | { type: 'run.completion_verified'; runId: string; at: string; checks: readonly string[] }
  | { type: 'skill.activated'; runId: string; at: string; skillId: string; source: 'plugin' | 'user' | 'project' | 'registry'; allowedTools?: readonly string[]; skillRevision?: string; requiresApproval?: readonly string[]; commandPolicyVersion?: string; commandAuthorizationSource?: 'interactive' }
  | { type: 'tool.rejected'; runId: string; at: string; invocationId: string; toolName: string; reason: 'policy' | 'approval' | 'input'; transcriptRecorded?: true }
) & { schemaVersion?: 1 };
export interface ToolInvocation {
  id: string;
  runId: string;
  toolName: string;
  input: unknown;
  inputDigest: string;
  host: 'local' | 'remote';
}
export interface ToolExecutionRecord {
  invocation: ToolInvocation;
  outcome: 'succeeded' | 'failed' | 'unknown';
  result?: unknown;
  /** Persisted event revision for cross-host replay diagnostics. */
  revision: number;
}
export interface RuntimeSnapshot {
  runId: string;
  sessionId?: string;
  state: RuntimeState;
  revision: number;
  /** Original limit for newly created inline runs; absent in historical streams. */
  modelTurnLimit?: number;
  pendingTools: Readonly<Record<string, 'prepared' | 'succeeded' | 'failed' | 'unknown'>>;
  queuedTools: Readonly<Record<string, { toolName: string; inputDigest: string }>>;
  completionVerified: boolean;
  retryableAfterReconciliation?: true;
  activeSkills: readonly string[];
  /** Null means the skill imposes no additional tool constraints. */
  skillToolConstraints: Readonly<Record<string, readonly string[] | null>>;
  /** Additional approval scopes; absence preserves historical event compatibility. */
  skillApprovalTools?: Readonly<Record<string, readonly string[]>>;
  /** Explicit Host activation authorization; absent for historical activations. */
  skillCommandPolicyVersions?: Readonly<Record<string, string>>;
  skillInteractiveCommandApprovals?: Readonly<Record<string, true>>;
}
export interface RuntimeEventStore {
  append(runId: string, expectedRevision: number, events: readonly RuntimeEvent[]): Promise<number>;
  read(runId: string): Promise<readonly RuntimeEvent[]>;
}
export interface RuntimeHost {
  execute(invocation: ToolInvocation): Promise<unknown>;
}
const transitions: Readonly<Record<RuntimeState, readonly RuntimeState[]>> = {
  created: ['preparing_context', 'cancelled', 'interrupted'],
  preparing_context: ['calling_model', 'failed', 'cancelled', 'interrupted'],
  calling_model: ['validating_tools', 'persisting_results', 'completed', 'failed', 'cancelled', 'interrupted'],
  validating_tools: ['awaiting_approval', 'executing_tools', 'failed', 'cancelled', 'interrupted'],
  awaiting_approval: ['executing_tools', 'cancelled', 'interrupted'],
  executing_tools: ['persisting_results', 'failed', 'cancelled', 'interrupted'],
  persisting_results: ['preparing_context', 'completed', 'failed', 'cancelled', 'interrupted'],
  interrupted: ['preparing_context', 'failed', 'cancelled'],
  completed: [], failed: [], cancelled: [],
};
export function canTransition(from: RuntimeState, to: RuntimeState): boolean {
  return transitions[from].includes(to);
}
/** Pure replay: the event stream is the authority, not the last UI message. */
export function replayRuntime(runId: string, events: readonly RuntimeEvent[]): RuntimeSnapshot {
  // Persisted identities are data, not object properties inherited from Object.prototype.
  // Keep the existing Record snapshot contract but use prototype-free dictionaries.
  const pendingTools: Record<string, 'prepared' | 'succeeded' | 'failed' | 'unknown'> = Object.create(null);
  const queuedTools: Record<string, { toolName: string; inputDigest: string }> = Object.create(null);
  let state: RuntimeState = 'created';
  let revision = 0;
  let created = false;
  let sessionId: string | undefined;
  let modelTurnLimit: number | undefined;
  let completionVerified = false;
  let reconciledSinceCancellation = false;
  // The Gateway can rebuild a complete tool transcript from successful
  // receipts. Failed outcomes stay recorded but do not reopen this run.
  const canRetryCancellation = () => state === 'cancelled' && reconciledSinceCancellation &&
    Object.values(pendingTools).every(value => value === 'succeeded');
  const activeSkills = new Set<string>();
  const skillToolConstraints: Record<string, readonly string[] | null> = Object.create(null);
  const skillRevisions = new Map<string, string>();
  const skillSources = new Map<string, string>();
  const skillCommandPolicyVersions: Record<string, string> = Object.create(null);
  const skillInteractiveCommandApprovals: Record<string, true> = Object.create(null);
  const skillApprovalTools: Record<string, readonly string[]> = Object.create(null);
  for (const event of events) {
    if (!event || typeof event !== 'object' || Array.isArray(event) ||
        typeof event.runId !== 'string' || !event.runId.trim() ||
        typeof event.at !== 'string' || !event.at.trim())
      throw new Error('Malformed runtime event envelope');
    if (event.runId !== runId) throw new Error('Runtime event belongs to another run');
    if (event.schemaVersion !== undefined && event.schemaVersion !== 1) throw new Error('Unsupported runtime event schema');
    if (event.type === 'run.created') {
      if (created || revision !== 0) throw new Error('Duplicate run creation');
      if (event.sessionId !== undefined && (typeof event.sessionId !== 'string' || !event.sessionId.trim())) throw new Error('Invalid runtime session identity');
      sessionId = event.sessionId;
      if (event.modelTurnLimit !== undefined &&
          (!Number.isSafeInteger(event.modelTurnLimit) || event.modelTurnLimit < 1))
        throw new Error('Invalid persisted model turn limit');
      modelTurnLimit = event.modelTurnLimit;
      created = true;
    } else if (!created) {
      throw new Error('Runtime event stream missing creation');
    } else if (event.type === 'run.transitioned') {
      if (event.from !== state || !canTransition(state, event.to)) throw new Error('Invalid runtime transition');
      if (event.to === 'completed' && (Object.keys(queuedTools).some(id => !Object.hasOwn(pendingTools, id)) || Object.values(pendingTools).some(value => value === 'prepared' || value === 'unknown')))
        throw new Error('Cannot complete with unsettled tools');
      if (event.to === 'completed' && !completionVerified) throw new Error('Completion requires independent verification');
      if (event.to !== 'completed') completionVerified = false;
      state = event.to;
      if (state === 'cancelled') reconciledSinceCancellation = false;
    } else if (event.type === 'run.retry_after_reconciliation') {
      // This is a recorded explicit host retry, not a normal Worker-driven
      // transition. All original claims and receipts remain in the stream.
      if (!canRetryCancellation())
        throw new Error('Retry requires a reconciled cancelled run with successful tool receipts');
      reconciledSinceCancellation = false;
      state = 'executing_tools';
    } else if (event.type === 'tool.proposed') {
      if (state !== 'validating_tools' || !event.invocationId.trim() ||
          !event.toolName.trim() || !/^[a-f0-9]{64}$/.test(event.inputDigest) ||
          Object.hasOwn(queuedTools, event.invocationId) ||
          Object.hasOwn(pendingTools, event.invocationId))
        throw new Error('Invalid queued tool proposal');
      queuedTools[event.invocationId] = { toolName: event.toolName, inputDigest: event.inputDigest };
    } else if (event.type === 'tool.prepared') {
      const invocation = event.invocation;
      if (state !== 'executing_tools' || invocation.runId !== runId ||
          !invocation.id?.trim() || !invocation.toolName?.trim() ||
          (invocation.host !== 'local' && invocation.host !== 'remote') ||
          Object.hasOwn(pendingTools, invocation.id))
        throw new Error('Invalid tool preparation');
      // Model-driven runs must only execute a tool from their durable batch.
      // Standalone Gateway jobs may have no proposals at all.
      if (Object.keys(queuedTools).length && !Object.hasOwn(queuedTools, invocation.id))
        throw new Error('Tool invocation is not the queued model proposal');
      const serialized = JSON.stringify(invocation.input);
      if (serialized === undefined ||
          createHash('sha256').update(serialized).digest('hex') !== invocation.inputDigest)
        throw new Error('Tool invocation digest mismatch');
      if (queuedTools[invocation.id] && queuedTools[invocation.id].toolName !== invocation.toolName)
        throw new Error('Queued tool name mismatch');
      completionVerified = false;
      pendingTools[invocation.id] = 'prepared';
    } else if (event.type === 'tool.rejected') {
      if (typeof event.invocationId !== 'string' || !event.invocationId.trim() ||
          typeof event.toolName !== 'string' || !event.toolName.trim() ||
          !['policy', 'approval', 'input'].includes(event.reason) ||
          (event.transcriptRecorded !== undefined && event.transcriptRecorded !== true))
        throw new Error('Invalid tool rejection event');
      if (event.transcriptRecorded === true) {
        if (!['policy', 'approval', 'input'].includes(event.reason) || state !== 'executing_tools' ||
            !Object.hasOwn(queuedTools, event.invocationId) ||
            queuedTools[event.invocationId].toolName !== event.toolName ||
            Object.hasOwn(pendingTools, event.invocationId))
          throw new Error('Invalid recorded tool denial');
        pendingTools[event.invocationId] = 'failed';
      }
    } else if (event.type === 'skill.activated') {
      if (typeof event.skillId !== 'string' || !event.skillId.trim() ||
          !['plugin', 'user', 'project', 'registry'].includes(event.source) ||
          (event.source === 'registry' && (!event.skillRevision || event.commandPolicyVersion !== undefined)) ||
          state === 'completed' || state === 'failed' || state === 'cancelled')
        throw new Error('Invalid skill activation identity');
      if (event.allowedTools !== undefined &&
          (!Array.isArray(event.allowedTools) ||
           event.allowedTools.some(tool => typeof tool !== 'string' || !tool.trim())))
        throw new Error('Invalid skill tool constraints');
      if (event.requiresApproval !== undefined &&
          (!Array.isArray(event.requiresApproval) || event.requiresApproval.some(tool => typeof tool !== 'string' || !tool.trim())))
        throw new Error('Invalid Skill approval constraints');
      const allowed = event.allowedTools === undefined ? null : [...new Set(event.allowedTools)];
      const approval = event.requiresApproval === undefined ? undefined : [...new Set(event.requiresApproval)];
      const priorRevision = skillRevisions.get(event.skillId);
      const priorCommand = skillCommandPolicyVersions[event.skillId];
      if (event.commandPolicyVersion !== undefined && (!event.skillRevision || typeof event.commandPolicyVersion !== 'string' || !event.commandPolicyVersion || event.commandPolicyVersion.length > 256))
        throw new Error('Invalid Skill command authorization');
      if (event.commandAuthorizationSource !== undefined && (event.commandAuthorizationSource !== 'interactive' || !event.commandPolicyVersion))
        throw new Error('Invalid Skill interactive command authorization');
      if (priorCommand !== undefined && (event.commandPolicyVersion !== priorCommand ||
          !!skillInteractiveCommandApprovals[event.skillId] !== (event.commandAuthorizationSource === 'interactive')))
        throw new Error('Skill command authorization cannot change within a Run');
      if (event.commandPolicyVersion !== undefined) skillCommandPolicyVersions[event.skillId] = event.commandPolicyVersion;
      if (event.commandAuthorizationSource === 'interactive') skillInteractiveCommandApprovals[event.skillId] = true;
      if (event.skillRevision !== undefined && !/^[a-f0-9]{64}$/.test(event.skillRevision))
        throw new Error('Invalid Skill revision');
      if (priorRevision !== undefined && event.skillRevision !== priorRevision)
        throw new Error('Skill revision cannot change within a Run');
      // A repeated revision is not authority to replace its bound policy.
      if (priorRevision !== undefined &&
          (skillSources.get(event.skillId) !== event.source ||
           JSON.stringify(skillToolConstraints[event.skillId]) !== JSON.stringify(allowed) ||
           JSON.stringify(skillApprovalTools[event.skillId]) !== JSON.stringify(approval)))
        throw new Error('Skill revision cannot change its bound policy within a Run');
      if (event.skillRevision !== undefined) skillRevisions.set(event.skillId, event.skillRevision);
      skillSources.set(event.skillId, event.source);
      activeSkills.add(event.skillId);
      skillToolConstraints[event.skillId] = allowed;
      if (approval !== undefined) skillApprovalTools[event.skillId] = approval;
      else delete skillApprovalTools[event.skillId];
    } else if (event.type === 'run.completion_verified') {
      if ((state !== 'calling_model' && state !== 'persisting_results') ||
          completionVerified || !Array.isArray(event.checks) || !event.checks.length ||
          event.checks.some(check => typeof check !== 'string' || !check.trim()) ||
          (Object.keys(queuedTools).some(id => !Object.hasOwn(pendingTools, id)) || Object.values(pendingTools).some(value => value === 'prepared' || value === 'unknown')))
        throw new Error('Invalid completion verification');
      completionVerified = true;
    } else if (event.type === 'tool.settled') {
      if (event.outcome !== 'succeeded' && event.outcome !== 'failed' && event.outcome !== 'unknown')
        throw new Error('Invalid tool settlement outcome');
      if (typeof event.invocationId !== 'string' || !event.invocationId.trim() ||
          pendingTools[event.invocationId] !== 'prepared') throw new Error('Tool settlement without preparation');
      pendingTools[event.invocationId] = event.outcome;
    } else if (event.type === 'tool.reconciled') {
      if (typeof event.invocationId !== 'string' || !event.invocationId.trim() ||
          pendingTools[event.invocationId] !== 'unknown' || (event.outcome !== 'succeeded' && event.outcome !== 'failed'))
        throw new Error('Only unknown tool outcomes can be reconciled');
      pendingTools[event.invocationId] = event.outcome;
      if (state === 'cancelled') reconciledSinceCancellation = true;
    } else {
      throw new Error('Unknown runtime event type');
    }
    revision++;
  }
  if (!created) throw new Error('Runtime event stream missing creation');
  return { runId, sessionId, state, revision, pendingTools, queuedTools, completionVerified,
    ...(modelTurnLimit === undefined ? {} : { modelTurnLimit }),
    ...(canRetryCancellation() ? { retryableAfterReconciliation: true as const } : {}),
    activeSkills: [...activeSkills], skillToolConstraints,
    ...(Object.keys(skillApprovalTools).length ? { skillApprovalTools } : {}),
    ...(Object.keys(skillCommandPolicyVersions).length ? { skillCommandPolicyVersions } : {}),
    ...(Object.keys(skillInteractiveCommandApprovals).length ? { skillInteractiveCommandApprovals } : {}) };
}

/** Count accepted inline model decisions from validated Runtime history. A
 * provider attempt without a decision boundary (including compaction) is
 * not a turn. Durable queue Hosts may use their committed model steps instead. */
export function countInlineModelTurns(events: readonly RuntimeEvent[]): number {
  return events.filter(event => event.type === 'run.transitioned' &&
    event.from === 'calling_model' &&
    (event.to === 'validating_tools' || event.to === 'persisting_results' || event.to === 'completed')).length;
}

/** Shared bound calculation; the Host supplies its durable turn evidence. */
export function hasModelTurnBudget(used: number, limit: number): boolean {
  if (!Number.isSafeInteger(used) || used < 0 || !Number.isSafeInteger(limit) || limit < 1)
    throw new Error('Invalid model turn budget');
  return used < limit;
}
