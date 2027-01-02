import { recordPermissionDecision, traceApprovalWait, recordToolAuthorization } from './observability/agentTrace.js';
import { AgentRuntime } from './agent-runtime.js';
import type { RuntimeEventStore, RuntimeHost, ToolInvocation } from './runtime-contract.js';

export interface ToolDescriptor<Input = unknown> {
  name: string;
  host: ToolInvocation['host'];
  validate(input: unknown): Input | Promise<Input>;
}
export interface SkillActivationApproval {
  skillId: string;
  revision: string;
  allowedTools: readonly string[];
  policyVersion: string;
}
export interface ToolPolicyContext {
  runId: string;
  invocationId: string;
  toolName: string;
  input: unknown;
  /** Host-computed advisory permission updates, never implicit consent. */
  permissionSuggestions?: readonly import('./permissions/filesystem.js').FilesystemPermissionSuggestion[];
  /** Runtime-derived Skill authorization context; never provided by model input. */
  skillApprovalContext?: string;
  /** Host-certified eligibility for exact, Run-local command grants. */
  commandGrantEligible?: boolean;
  /** Host-derived consent target, not part of model input. */
  skillActivationApproval?: SkillActivationApproval;
  /** Host-derived Auto classifier fallback state for the approval
   * card; never provided by model input. */
  classifierNotice?: import('./permission-policy.js').ClassifierNotice;
  /** Host-derived path-check reason for the approval card
   * (docs/specs/permissions-and-approval.md); never model input. */
  permissionNotice?: import('./permission-policy.js').PermissionNotice;
}
export interface ToolAuthorization {
  /** Explicit allow only. No implicit approval or skill-provided privilege elevation. */
  evaluate(context: ToolPolicyContext): Promise<'allow' | 'deny' | 'ask'>;
  /** Structured reason for a deny from evaluate(), when the host
   * classified it; surfaces localize it instead of guessing a rule. */
  denialNotice?(context: ToolPolicyContext): Promise<import('./permission-policy.js').PermissionNotice | undefined>;
  approve?(context: ToolPolicyContext): Promise<boolean | { readonly kind: 'explicit_denial'; readonly feedback?: string } | { readonly kind: 'command_allow' } | { readonly kind: 'skill_activation_allow' } | { readonly kind: 'permission_update_allow'; readonly apply: () => Promise<void> }>;
  /** Only default approval gates may be satisfied by a previously confirmed command grant. */
  canReuseCommandGrant?(context: ToolPolicyContext): Promise<boolean>;
  /** Host matches authorized rules against real execution arguments and root. */
  matchesSkillCommand?(context: ToolPolicyContext, scopes: readonly (readonly string[] | null)[]): Promise<boolean>;
  /** Current explicit activation authorization, never inferred from Skill data. */
  skillCommandPolicyVersion?(skillId: string): Promise<string | undefined>;
  skillInteractivePolicyVersion?(skillId: string): Promise<string | undefined>;
  describeSkillActivation?(skillId: string): Promise<SkillActivationApproval | undefined>;
  /** Revalidate the exact live Skill identity, content and policy before reusing its authority. */
  verifySkillBinding?(binding: import('./skills-runtime.js').SkillBinding): Promise<boolean>;
  /** Required for callers that need to pin approvals to a mutable policy source. */
  policyVersion?(context?: ToolPolicyContext): Promise<string>;
}
/** Normalize host output before either durable journal or Runtime Event
 * persists it, so recovery compares the same bounded representation.
 */
export function normalizeToolOutput(result: unknown): unknown {
  let serialized: string | undefined;
  try { serialized = JSON.stringify(result); }
  catch { return { error: 'Tool output is not JSON serializable' }; }
  if (serialized === undefined) return null;
  if (new TextEncoder().encode(serialized).byteLength > 1024 * 1024)
    return { truncated: true, error: 'Tool output exceeded 1 MiB limit' };
  return result;
}

/** A rejected input can be corrected by the model without starting a new turn. */
export class InvalidToolInput extends Error {}

/** A policy refusal before host execution is a known no-effect result. */
export const POLICY_TOOL_DENIAL_MESSAGE = 'Tool invocation denied by policy. Respect this restriction; do not retry or bypass the denied operation.';
export class PolicyToolDenial extends Error {
  constructor(notice?: import('./permission-policy.js').PermissionNotice) {
    // The notice code rides in the message so activity surfaces can
    // localize the real reason (rule vs safety restriction); the
    // model-facing instruction is unchanged.
    super(notice
      ? `Tool invocation denied by policy [ocean-denial:${notice}]. Respect this restriction; do not retry or bypass the denied operation.`
      : POLICY_TOOL_DENIAL_MESSAGE);
  }
}

/** A confirmed denial from the approval host may be recorded as a tool result. */
export class ExplicitToolDenial extends Error {
  constructor(feedback?: string) {
    super(feedback
      ? `Permission denied by user. User feedback: ${feedback.slice(0, 2000)}`
      : 'Permission denied by host.');
  }
}

/**
 * One authorization boundary for local and remote hosts. Skills may filter
 * descriptors, but cannot supply or override the policy evaluator.
 */
export class ToolRuntime {
  private readonly agent: AgentRuntime;
  constructor(private readonly store: RuntimeEventStore, host: RuntimeHost, private readonly authorization: ToolAuthorization,
    private readonly reportPolicyDenials = false) {
    const guardedHost: RuntimeHost = {
      execute: async invocation => {
        return normalizeToolOutput(await host.execute(invocation));
      },
    };
    this.agent = new AgentRuntime(store, guardedHost);
  }
  private async rejected(runId: string, invocationId: string, toolName: string, reason: 'policy' | 'approval' | 'input'): Promise<void> {
    const snapshot = await this.agent.snapshot(runId);
    await this.store.append(runId, snapshot.revision, [{ type: 'tool.rejected', runId, at: new Date().toISOString(), invocationId, toolName, reason }]);
  }

  async invoke(runId: string, invocationId: string, descriptor: ToolDescriptor, rawInput: unknown): Promise<unknown> {
    let input: unknown;
    try { input = await descriptor.validate(rawInput); }
    catch (error) {
      await this.rejected(runId, invocationId, descriptor.name, 'input');
      throw error;
    }
    const context: ToolPolicyContext = { runId, invocationId, toolName: descriptor.name, input };
    const inputFingerprint = JSON.stringify(input);
    let policyVersion = await this.authorization.policyVersion?.(context);
    const decision = await this.authorization.evaluate(context);
    recordPermissionDecision('core', { runId, invocationId }, decision);
    if (decision === 'deny') {
      // An interactive host with a durable transcript may settle a known
      // refusal as a tool error. Never prepare/execute this invocation.
      if (this.reportPolicyDenials) {
        throw new PolicyToolDenial(
          await this.authorization.denialNotice?.(context).catch(() => undefined));
      }
      await this.rejected(runId, invocationId, descriptor.name, 'policy');
      throw new Error('Tool invocation denied by policy');
    }
    if (decision === 'ask') {
      const approve = this.authorization.approve;
      const verdict = approve ? await traceApprovalWait<Awaited<ReturnType<NonNullable<ToolAuthorization['approve']>>>>(
        { runId, invocationId }, () => approve.call(this.authorization, context)) : undefined;
      if (verdict && typeof verdict === 'object' && verdict.kind === 'explicit_denial') {
        throw new ExplicitToolDenial(verdict.feedback);
      }
      const update = verdict && typeof verdict === 'object' && verdict.kind === 'permission_update_allow' ? verdict : undefined;
      if (verdict !== true && !update) {
        // Hosts that settle denials as tool results get the same graceful
        // path for an approval refusal as for a policy refusal.
        if (this.reportPolicyDenials) throw new ExplicitToolDenial();
        await this.rejected(runId, invocationId, descriptor.name, 'approval');
        throw new Error('Tool invocation approval required');
      }
      // The policy is authoritative even after approval; a changed policy
      // cannot silently inherit a stale approval.
      if (policyVersion !== await this.authorization.policyVersion?.(context))
        throw new Error('Tool approval invalidated by policy change');
      if (JSON.stringify(input) !== inputFingerprint)
        throw new Error('Tool input changed after approval');
      if (update) {
        if (!this.authorization.policyVersion) throw new Error('Permission update requires a versioned policy');
        // The approval itself authorizes this exact invocation. The rule
        // written here governs future invocations only; this call must not
        // depend on the new rule re-matching it (execution-safety checks
        // may still ask for a command the user just approved). A hard
        // denial under the updated policy still refuses, explicitly.
        await update.apply();
        policyVersion = await this.authorization.policyVersion(context);
      }
      if (await this.authorization.evaluate(context) === 'deny') {
        throw new PolicyToolDenial(
          await this.authorization.denialNotice?.(context).catch(() => undefined));
      }
    }
    if (JSON.stringify(input) !== inputFingerprint) throw new Error('Tool input changed before execution');
    if (policyVersion !== await this.authorization.policyVersion?.(context)) throw new Error('Tool policy changed before execution');
    recordToolAuthorization('core', { runId, invocationId }, decision === 'ask' ? 'approval' : 'policy');
    return this.agent.executeTool(runId, invocationId, descriptor.name, input, descriptor.host);
  }
}
