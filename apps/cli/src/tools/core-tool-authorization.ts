import { bashPermissionDecision } from '@ocean/local-tools/tools/bash-approval.js';
import { debugCaptureToken, recordPermissionDenial, type PermissionDenialStage } from '../observability/debugLog.js';
import type { ToolAuthorization, SkillActivationApproval, SkillBinding, PermissionNotice } from '@ocean/core';

/** Structured path-check outcome (docs/specs/permissions-and-approval.md).
 * A restriction ask hit a real limit (explicit rule, sensitive,
 * protected or credential path, planning) and always cards; an
 * unproven ask only means read-only could not be proven, so Auto
 * sends it to the classifier and Manual still cards it. */
export interface AdditionalPermissionRestriction {
  action: 'deny' | 'ask';
  kind: 'restriction' | 'unproven';
  notice?: PermissionNotice;
  reason?: string;
}
export type AdditionalPermissionDecision =
  | 'deny' | 'ask' | undefined | AdditionalPermissionRestriction;

export function additionalPermissionAction(
  decision: AdditionalPermissionDecision,
): 'deny' | 'ask' | undefined {
  return decision && typeof decision === 'object'
    ? decision.action : decision;
}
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
  additionalPermission?: (input: unknown) => Promise<AdditionalPermissionDecision>;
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
  // Path-check reason per invocation, handed to the approval card
  // through approve() and to the denial surface through
  // denialNotice(); never part of model input.
  const permissionNotices = new Map<string, {
    notice: PermissionNotice;
    at: number;
  }>();
  const rememberPermissionNotice = (
    invocationId: string,
    notice: PermissionNotice | undefined,
  ): void => {
    if (!notice) return;
    const now = Date.now();
    for (const [key, entry] of permissionNotices) {
      if (now - entry.at > 5 * 60_000) permissionNotices.delete(key);
    }
    permissionNotices.delete(invocationId);
    permissionNotices.set(invocationId, { notice, at: now });
    while (permissionNotices.size > 128) {
      permissionNotices.delete(
        permissionNotices.keys().next().value as string);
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
      const denied = (reason: string, stage:PermissionDenialStage, notice?: PermissionNotice) => {
        rememberPermissionNotice(context.invocationId,
          notice ?? 'restriction-denied');
        try { recordPermissionDenial(capture,context.invocationId,context.toolName,stage); } catch { /* diagnostics cannot change authorization */ }
        try { onDenied?.({ invocationId: context.invocationId, toolName: context.toolName, input, reason }); } catch { /* telemetry cannot change authorization */ }
        return 'deny' as const;
      };
      const noticeForReason = (reason: string): PermissionNotice =>
        /plan mode/i.test(reason) ? 'planning-denied'
        : /credential|environment file|\.env\b|private.key/i.test(reason)
          ? 'credential-denied'
        : /protected/i.test(reason) ? 'protected-denied'
        : /outside (?:the )?workspace|outside allowed/i.test(reason)
          ? 'outside-workspace-denied'
        : /rule/i.test(reason) ? 'rule-denied'
        : 'restriction-denied';
      // Structured notice from the policy engine decision itself, for
      // asks/denies the tool path check did not label (explicit rule,
      // planning): the surface names the real reason instead of a
      // generic restriction.
      const detailNotice = (
        action: 'ask' | 'deny',
      ): PermissionNotice | undefined => {
        try {
          const detail = policy.evaluateDecision(
            context.toolName, input, tool?.permissionServer);
          if (detail.action !== action) return undefined;
          if (detail.source === 'plan') {
            return action === 'deny' ? 'planning-denied' : 'restriction-ask';
          }
          if (detail.source === 'rule' || detail.source === 'deny-rule') {
            return action === 'deny' ? 'rule-denied' : 'rule-ask';
          }
          const byReason = noticeForReason(detail.reason);
          if (byReason !== 'restriction-denied') {
            return action === 'deny' ? byReason : 'restriction-ask';
          }
          return undefined;
        } catch {
          return undefined;
        }
      };
      // Auto classifier reviews only a plain default ask; tool-specific
      // guards (beforeApproval/additional/requiresApproval) still win below.
      const classifyAsk = async (
        unprovenReason?: string,
      ): Promise<'allow' | 'ask' | 'deny'> => {
        // Adapters without the Auto resolver keep the plain ask; a
        // synchronous throw must not escape evaluate().
        if (typeof policy.resolveAutoDecision !== 'function') return 'ask';
        // An unproven path ask (symlink alias, unverified identity)
        // can sit on an underlying allow — an in-workspace read, an
        // Auto workspace edit — which the classifier layer would
        // otherwise never review. Present it as the plain default
        // ask it is; an explicit ask/deny rule still wins outright
        // and planning/dontAsk still gate inside the resolver.
        let decisionOverride:
          Parameters<PermissionPolicy['resolveAutoDecision']>[3];
        if (unprovenReason) {
          const detail = policy.evaluateDecision(
            context.toolName, input, tool?.permissionServer);
          if (detail.action === 'deny') {
            return denied(detail.reason, 'policy',
              detailNotice('deny'));
          }
          if (detail.action === 'ask' && detail.source !== 'default') {
            rememberPermissionNotice(
              context.invocationId, detailNotice('ask'));
            return 'ask';
          }
          decisionOverride = {
            action: 'ask', source: 'default', reason: unprovenReason,
            policyVersion: detail.policyVersion,
          };
        }
        const resolved = await policy.resolveAutoDecision(context.toolName, input, tool?.permissionServer, decisionOverride, {
          classify: classifier?.classify,
          userRequest: classifier?.userRequest?.(),
        }).catch(() => undefined);
        if (!resolved || resolved.action === 'ask') {
          rememberPermissionNotice(
            context.invocationId, detailNotice('ask'));
          if (resolved?.classifierNotice) {
            rememberNotice(context.invocationId, resolved.classifierNotice);
          }
          return 'ask';
        }
        classifierNotices.delete(context.invocationId);
        if (resolved.action === 'deny') {
          return denied(resolved.reason, 'policy',
            resolved.source === 'classifier'
              ? 'classifier-denied' : noticeForReason(resolved.reason));
        }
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
          return denied('Plan file denied by active permission policy','plan_guard','planning-denied');
        return 'allow';
      }
      if (policyDecision === 'deny') {
        // The engine decision carries no reason; the tool's own path
        // check classifies the hard denial (credential, protected,
        // outside, explicit rule) for the activity surface. It only
        // labels the denial, it cannot lift it.
        const probe = await tool?.additionalPermission?.(input)
          .catch(() => undefined);
        const notice = probe && typeof probe === 'object'
          && probe.action === 'deny' ? probe.notice : undefined;
        return denied('Denied by active permission policy','policy',
          notice ?? detailNotice('deny'));
      }
      const blocked = await tool?.beforeApproval?.(input);
      if (blocked) return denied(blocked,blocked.startsWith('Plan mode ') ? 'plan_guard':'tool_guard',noticeForReason(blocked));
      const additional = await tool?.additionalPermission?.(input);
      const additionalAction = additionalPermissionAction(additional);
      const additionalNotice = additional && typeof additional === 'object'
        ? additional.notice : undefined;
      if (additionalAction === 'deny') {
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
        return denied(
          additional && typeof additional === 'object' && additional.reason
            ? additional.reason
            : 'Denied by tool-specific permission checks',
          'additional_permission', additionalNotice);
      }
      if (additionalAction === 'ask') {
        rememberPermissionNotice(context.invocationId, additionalNotice);
        if (await tool?.classifierEligibleAsk?.(input).catch(() => false)) {
          const mode = (() => {
            try { return policy.getSelectedMode(); } catch { return undefined; }
          })();
          if (mode === 'bypass') return 'allow';
          if (mode === 'auto') return classifyAsk();
          return 'ask';
        }
        // Only an ask that merely could not prove read-only goes to
        // the Auto classifier; a restriction ask (explicit rule,
        // sensitive/protected/credential path, planning) cards in
        // every tier and the classifier cannot overturn it
        // (docs/specs/permissions-and-approval.md).
        if (additional && typeof additional === 'object'
          && additional.kind === 'unproven') {
          const mode = (() => {
            try { return policy.getSelectedMode(); } catch { return undefined; }
          })();
          if (mode === 'auto') {
            return classifyAsk(
              (additional as AdditionalPermissionRestriction).reason
              ?? 'The path could not be proven ordinary.');
          }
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
          if (mode === 'manual') {
            rememberPermissionNotice(
              context.invocationId, detailNotice('ask'));
            return 'ask';
          }
        }
        return classifyAsk();
      }
      if (tool?.internalResourcePermission) {
        const decision = policy.evaluateDecision(context.toolName, input, tool.permissionServer);
        if (decision.action === 'deny') return denied(decision.reason,'internal_resource',noticeForReason(decision.reason));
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
      if (policyDecision === 'ask' || requiresApproval) {
        rememberPermissionNotice(context.invocationId, detailNotice('ask'));
        return 'ask';
      }
      return 'allow';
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
    denialNotice: async context =>
      permissionNotices.get(context.invocationId)?.notice,
    approve: approve ? async context => {
      let permissionSuggestions: readonly import('@ocean/core').FilesystemPermissionSuggestion[] = [];
      try { permissionSuggestions = await tools[context.toolName]?.permissionSuggestions?.(context.input) ?? []; }
      catch { /* Suggestions are advisory; an error cannot grant permission. */ }
      const classifierNotice = classifierNotices.get(context.invocationId)?.notice;
      classifierNotices.delete(context.invocationId);
      const permissionNotice = permissionNotices.get(context.invocationId)?.notice;
      const result = await approve({ ...context, permissionSuggestions,
        ...(classifierNotice ? { classifierNotice } : {}),
        ...(permissionNotice ? { permissionNotice } : {}) });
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
