import { bashPermissionDecision } from '@ocean/local-tools/tools/bash-approval.js';
import { debugCaptureToken, recordPermissionDenial, type PermissionDenialStage } from '../observability/debugLog.js';
import type { ToolAuthorization, SkillActivationApproval, SkillBinding } from '@ocean/core';
import type { PermissionPolicy } from '@ocean/local-tools/utils/permission-policy.js';
import type { DenialEvent } from '../utils/permissions/recentDenials.js';
import type { ClassifyFn } from '@ocean/core/auto-classifier';

export interface CliToolGate {
  requiresApproval?: boolean | ((input: unknown) => boolean);
  /** Native root Plan File binding. undefined is ordinary tool dispatch. */
  planFilePermission?: (input:unknown)=>'allow'|'deny'|undefined;
  beforeApproval?: (input: unknown) => Promise<string | undefined> | string | undefined;
  /** Full reference engine bound to the live CLI host. */
  evaluateBashPermission?: (input: Record<string, unknown>) => Promise<'allow' | 'ask' | 'deny'>;
  /** Host-resolved cwd evidence; model input cannot assert this authority. */
  verifyBashDefaultCwd?: (input: Record<string, unknown>) => Promise<boolean>;
  verifyBashScopedRead?: (input: Record<string, unknown>) => Promise<boolean>;
  commandGrantEligible?: (input: unknown) => boolean | Promise<boolean>;
  commandRulesMatch?: (input: unknown, scopes: readonly (readonly string[] | null)[]) => boolean | Promise<boolean>;
  permissionServer?: string;
  permissionSuggestions?: (input: unknown) => Promise<readonly import('@ocean/core').FilesystemPermissionSuggestion[]>;
  additionalPermission?: (input: unknown) => Promise<'deny' | 'ask' | undefined>;
  /** The ask is a plain default ask (exempt launch configuration):
   * Auto classifies it, bypass passes it, Manual still cards it —
   * the same tiers as an ordinary file write (docs/specs/permissions-and-approval.md). */
  classifierEligibleAsk?: (input: unknown) => Promise<boolean>;
  /** Host-certified scoped internal resource; only default asks are exempt. */
  internalResourcePermission?: (input: unknown) => Promise<boolean>;
  /** Host-only recall from a discovered subagent definition, not model input. */
  readAgentMemory?: (binding: import('../subagents/agentMemory.js').AgentMemoryBinding) => string | undefined;
  skillCommandPolicyVersion?: (skillId: string) => string | undefined;
  skillInteractivePolicyVersion?: (skillId: string) => string | undefined;
  describeSkillActivation?: (skillId: string) => SkillActivationApproval | undefined;
  verifySkillBinding?: (binding: SkillBinding) => boolean;
}

/** Bridge existing layered CLI permissions and tool-specific safety guards.
 * An allowed policy decision cannot bypass a tool's own approval requirement.
 */
export function createCliToolAuthorization(
  policy: PermissionPolicy,
  approve?: ToolAuthorization['approve'],
  tools: Readonly<Record<string, CliToolGate>> = {},
  onDenied?: (event: DenialEvent) => void,
  classifier?: { classify?: ClassifyFn; userRequest?: () => string | undefined },
): ToolAuthorization {
  // Classifier fallback state per invocation, handed to the approval
  // card through approve(); never part of model input.
  const classifierNotices = new Map<string, {
    notice: NonNullable<import('@ocean/core').ClassifierNotice>;
    at: number;
  }>();
  const rememberNotice = (
    invocationId: string,
    notice: NonNullable<import('@ocean/core').ClassifierNotice>,
  ): void => {
    const now = Date.now();
    for (const [key, entry] of classifierNotices) {
      if (now - entry.at > 5 * 60_000) classifierNotices.delete(key);
    }
    classifierNotices.delete(invocationId);
    classifierNotices.set(invocationId, { notice, at: now });
    while (classifierNotices.size > 128) {
      classifierNotices.delete(
        classifierNotices.keys().next().value as string);
    }
  };
  return {
    evaluate: async context => {
      const input = context.input as Record<string, unknown>;
      const tool = tools[context.toolName];
      const capture=debugCaptureToken();
      const policyDecision = context.toolName === 'bash' && typeof policy.evaluateDecision === 'function'
        ? tool?.evaluateBashPermission
          ? await tool.evaluateBashPermission(input).catch(()=>'deny' as const)
          : bashPermissionDecision(input, policy, await tool?.verifyBashDefaultCwd?.(input).catch(() => false), await tool?.verifyBashScopedRead?.(input).catch(() => false))
        : policy.evaluate(context.toolName, input, tool?.permissionServer);
      const denied = (reason: string, stage:PermissionDenialStage) => {
        try { recordPermissionDenial(capture,context.invocationId,context.toolName,stage); } catch { /* diagnostics cannot change authorization */ }
        try { onDenied?.({ invocationId: context.invocationId, toolName: context.toolName, input, reason }); } catch { /* telemetry cannot change authorization */ }
        return 'deny' as const;
      };
      // Auto classifier reviews only a plain default ask; tool-specific
      // guards (beforeApproval/additional/requiresApproval) still win below.
      const classifyAsk = async (): Promise<'allow' | 'ask' | 'deny'> => {
        // Adapters without the Auto resolver keep the plain ask; a
        // synchronous throw must not escape evaluate().
        if (typeof policy.resolveAutoDecision !== 'function') return 'ask';
        const resolved = await policy.resolveAutoDecision(context.toolName, input, tool?.permissionServer, undefined, {
          classify: classifier?.classify,
          userRequest: classifier?.userRequest?.(),
        }).catch(() => undefined);
        if (!resolved || resolved.action === 'ask') {
          if (resolved?.classifierNotice) {
            rememberNotice(context.invocationId, resolved.classifierNotice);
          }
          return 'ask';
        }
        classifierNotices.delete(context.invocationId);
        if (resolved.action === 'deny') return denied(resolved.reason, 'policy');
        // Only a classifier verdict may lift the host ask. The policy
        // re-evaluation alone (e.g. a read-only segment allow) must not
        // override host evidence: explicit Git asks, unverified cwd and
        // planning restrictions already produced this ask.
        return resolved.source === 'classifier' ? 'allow' : 'ask';
      };
      const planFileDecision=tool?.planFilePermission?.(input);
      if(planFileDecision!==undefined){
        const decision=policy.evaluateDecision(context.toolName,input,tool?.permissionServer);
        if(planFileDecision==='deny'||decision.managedRulesOnly||decision.action==='ask'||decision.action==='deny'&&decision.source!=='plan')
          return denied('Plan file denied by active permission policy','plan_guard');
        return 'allow';
      }
      if (policyDecision === 'deny') return denied('Denied by active permission policy','policy');
      const blocked = await tool?.beforeApproval?.(input);
      if (blocked) return denied(blocked,blocked.startsWith('Plan mode ') ? 'plan_guard':'tool_guard');
      const additional = await tool?.additionalPermission?.(input);
      if (additional === 'deny') {
        // The PowerShell path-evidence layer denies creating the
        // launch parent directory as a protected write; the host's
        // classifier-eligible check has already proven the command
        // is exactly the exempt launch form (audit-clean, plain
        // default ask per statement, no path restriction), so it
        // follows the ordinary three tiers instead. No other tool's
        // additional deny is ever overridden this way.
        if (context.toolName === 'powershell'
          && await tool?.classifierEligibleAsk?.(input).catch(() => false)) {
          const mode = (() => {
            try { return policy.getSelectedMode(); } catch { return undefined; }
          })();
          if (mode === 'bypass') return 'allow';
          if (mode === 'auto') return classifyAsk();
          return 'ask';
        }
        return denied('Denied by tool-specific permission checks','additional_permission');
      }
      if (additional === 'ask') {
        if (await tool?.classifierEligibleAsk?.(input).catch(() => false)) {
          const mode = (() => {
            try { return policy.getSelectedMode(); } catch { return undefined; }
          })();
          if (mode === 'bypass') return 'allow';
          if (mode === 'auto') return classifyAsk();
        }
        return 'ask';
      }
      if (context.toolName === 'bash' && typeof policy.evaluateDecision === 'function') {
        if (policyDecision !== 'ask') return policyDecision;
        // The exempt launch shell write is a plain default ask:
        // bypass passes it and manual cards it, like a file write.
        if (await tool?.classifierEligibleAsk?.(input).catch(() => false)) {
          const mode = (() => {
            try { return policy.getSelectedMode(); } catch { return undefined; }
          })();
          if (mode === 'bypass') return 'allow';
          if (mode === 'manual') return 'ask';
        }
        return classifyAsk();
      }
      if (tool?.internalResourcePermission) {
        const decision = policy.evaluateDecision(context.toolName, input, tool.permissionServer);
        if (decision.action === 'deny') return denied(decision.reason,'internal_resource');
        if (!decision.managedRulesOnly && (decision.action === 'allow' || decision.source === 'default') &&
            await tool.internalResourcePermission(input)) return 'allow';
      }
      let requiresApproval = false;
      try {
        requiresApproval = typeof tool?.requiresApproval === 'function'
          ? tool.requiresApproval(input)
          : tool?.requiresApproval === true;
      } catch {
        requiresApproval = true;
      }
      if (policyDecision === 'ask' && !requiresApproval) return classifyAsk();
      if (requiresApproval
          && await tool?.classifierEligibleAsk?.(input).catch(() => false)) {
        // The exempt launch write is a plain default ask even when
        // the tool itself always asks (PowerShell): bypass passes
        // it, Auto classifies it, Manual still cards it.
        const mode = (() => {
          try { return policy.getSelectedMode(); } catch { return undefined; }
        })();
        if (mode === 'bypass') return 'allow';
        if (mode === 'auto') return classifyAsk();
      }
      return policyDecision === 'ask' || requiresApproval ? 'ask' : 'allow';
    },
    canReuseCommandGrant: async context => {
      const input = context.input as Record<string, unknown>;
      const tool = tools[context.toolName];
      // Explicit Ask, managed rules and mandatory tool interaction never
      // inherit a command grant. Both live policy adapters must agree.
      return !!(await tool?.commandGrantEligible?.(input)) && policy.allowsCommandGrant(context.toolName, input, tool?.permissionServer) &&
        !(tool?.beforeApproval && await tool.beforeApproval(input)) && !await tool?.additionalPermission?.(input);
    },
    matchesSkillCommand: async (context, scopes) => {
      const input = context.input as Record<string, unknown>;
      const tool = tools[context.toolName];
      return !!(await tool?.commandGrantEligible?.(input)) &&
        policy.allowsCommandGrant(context.toolName, input, tool?.permissionServer) &&
        !!(await tool?.commandRulesMatch?.(input, scopes)) &&
        !(tool?.beforeApproval && await tool.beforeApproval(input)) && !await tool?.additionalPermission?.(input);
    },
    skillCommandPolicyVersion: async skillId => {
      const version = policy.skillCommandPolicyVersion(skillId);
      return version && tools.activate_skill?.skillCommandPolicyVersion?.(skillId) === version ? version : undefined;
    },
    skillInteractivePolicyVersion: async skillId => {
      const version = policy.skillInteractivePolicyVersion(skillId);
      return version && tools.activate_skill?.skillInteractivePolicyVersion?.(skillId) === version ? version : undefined;
    },
    describeSkillActivation: async skillId => {
      const target = tools.activate_skill?.describeSkillActivation?.(skillId);
      return target && policy.skillInteractivePolicyVersion(skillId) === target.policyVersion ? target : undefined;
    },
    verifySkillBinding: async binding => !!tools.activate_skill?.verifySkillBinding?.(binding),
    policyVersion: async context => policy.getPolicyVersion(context?.toolName),
    approve: approve ? async context => {
      let permissionSuggestions: readonly import('@ocean/core').FilesystemPermissionSuggestion[] = [];
      try { permissionSuggestions = await tools[context.toolName]?.permissionSuggestions?.(context.input) ?? []; }
      catch { /* Suggestions are advisory; an error cannot grant permission. */ }
      const classifierNotice = classifierNotices.get(context.invocationId)?.notice;
      classifierNotices.delete(context.invocationId);
      const result = await approve({ ...context, permissionSuggestions,
        ...(classifierNotice ? { classifierNotice } : {}) });
      // Approving the action the paused Auto classifier popped resumes
      // Auto (issue 6); resume() is a no-op when not paused, and an
      // explicit denial never resumes.
      const denied = result !== null && typeof result === 'object'
        && (result as { kind?: unknown }).kind === 'explicit_denial';
      if (result && !denied) {
        try { policy.resumeClassifierBreaker(); } catch { /* breaker stays paused */ }
      }
      return result;
    } : undefined,
  };
}
