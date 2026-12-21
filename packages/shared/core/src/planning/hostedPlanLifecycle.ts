import type { HostedPlanState } from '@ocean/contracts';
import type { AutoPolicies, PermissionDecision, PermissionMode } from '../permission-policy.js';
import { planningTransitionBlock } from '../permissions/permissionUpdate.js';
import { planningApprovalBlock } from './transitionAuthorization.js';
import { createHostedPlan, readHostedPlan, PLAN_ENTRY_QUESTION, PLAN_ENTRY_APPROVE, PLAN_ENTRY_DECLINE } from './hostedPlan.js';
import { resolvePlanReview, reviewDigest, type PlanReviewResponse, type PlanReviewDecision } from '../planReview.js';

/** Host-independent planning inputs. Storage and transactional claiming of
 * the pending invocation remain the responsibility of the host. */
export interface HostedPlanningContext {
  metadata: Record<string, unknown> | null | undefined;
  isSubagent: boolean;
  unrestricted: boolean;
}
export function hostedPlanningSessionAvailable(context: HostedPlanningContext): boolean {
  const m = context.metadata;
  return !!m && context.unrestricted && !context.isSubagent &&
    !m.nonInteractive && !m.planOnly &&
    typeof m.sessionId === 'string' && typeof m.chatUserMessageId === 'string';
}
export function hostedPlanningStateBlock(context: HostedPlanningContext, direction: 'enter' | 'exit'): string | undefined {
  const m = context.metadata;
  if (!hostedPlanningSessionAvailable(context)) return 'Private planning is no longer authorized.';
  if (direction === 'enter' && (m?.reviewBeforeExecution || m?.hostedPlan))
    return 'Plan entry is no longer available.';
  if (direction === 'exit' && (m?.reviewBeforeExecution !== true || !m.hostedPlan))
    return 'No active private plan document.';
  return undefined;
}

/** Both native and durable planning use the same transition guard.
 * Planning is an independent restriction, not a permission mode. */
export function hostedPlanningTransitionBlock(
  context: HostedPlanningContext, direction: 'enter' | 'exit',
  policy: { mode: PermissionMode; autoPolicies?: AutoPolicies },
  decision: PermissionDecision, expectedVersion?: string,
): string | undefined {
  const stateBlock = hostedPlanningStateBlock(context, direction);
  if (stateBlock) return stateBlock;
  return planningTransitionBlock({
    direction, planning: direction === 'exit',
    dontAsk: policy.mode === 'auto' && policy.autoPolicies?.dontAsk === true,
    activeSession: true, invalidPolicy: decision.source === 'invalid',
    managedRulesOnly: !!decision.managedRulesOnly, managedMode: false,
  }) ?? planningApprovalBlock({ ...decision, expectedVersion });
}
type Rejected = { ok: false; reason: 'stale' | 'invalid'; message: string };
const rejected = (reason: Rejected['reason'], message: string): Rejected => ({ ok: false, reason, message });

/** Entire durable entry decision, previously implemented in RunService.
 * No model argument can authorize creation of the plan. */
export function resolveHostedPlanEntry(input: {
  runId: string; context: HostedPlanningContext; policy: { mode: PermissionMode; autoPolicies?: AutoPolicies };
  decision: PermissionDecision; expectedVersion: string; response: PlanReviewResponse;
}): Rejected | { ok: true; decision: 'decline' } | { ok: true; decision: 'enter'; plan: HostedPlanState } {
  const { context, response } = input;
  const block = hostedPlanningStateBlock(context, 'enter');
  if (block) return rejected('stale', block);
  const answer = response.status === 'answered' ? response.answers[PLAN_ENTRY_QUESTION] : PLAN_ENTRY_DECLINE;
  if ((response.status === 'answered' && Object.keys(response.answers).length !== 1) ||
      (answer !== PLAN_ENTRY_APPROVE && answer !== PLAN_ENTRY_DECLINE))
    return rejected('invalid', 'Invalid plan entry response.');
  if (answer === PLAN_ENTRY_DECLINE) return { ok: true, decision: 'decline' };
  const permissionBlock = hostedPlanningTransitionBlock(context, 'enter', input.policy, input.decision, input.expectedVersion);
  if (permissionBlock) return rejected('stale', permissionBlock);
  return { ok: true, decision: 'enter', plan: createHostedPlan(input.runId, context.metadata!.sessionId as string, input.decision.policyVersion) };
}

/** Entire durable ExitPlanMode review decision. Legacy explicit-review
 * records also use resolvePlanReview, but cannot release a private document. */
export function resolveHostedPlanReview(input: {
  runId: string; reviewId: string; context: HostedPlanningContext;
  review: { text: string; digest: string }; response: PlanReviewResponse;
  policy: { mode: PermissionMode; autoPolicies?: AutoPolicies }; decision: PermissionDecision;
}): Rejected | { ok: true; decision: PlanReviewDecision } {
  const { context, review } = input;
  let plan: HostedPlanState;
  try { plan = readHostedPlan(context.metadata?.hostedPlan, input.runId, context.metadata?.sessionId); }
  catch { return rejected('stale', 'Private plan identity or content changed.'); }
  if (plan.content !== review.text) return rejected('stale', 'Plan review has changed.');
  const block = hostedPlanningTransitionBlock(context, 'exit', input.policy, input.decision, plan.policyVersion);
  if (block) return rejected('stale', block);
  const resolution = resolvePlanReview({
    runId: input.runId, reviewId: input.reviewId, plan: review,
    reviewPending: context.metadata?.reviewBeforeExecution === true,
    planOnly: Boolean(context.metadata?.planOnly), isSubagent: context.isSubagent,
    response: input.response,
  });
  return resolution.ok ? resolution : rejected(resolution.reason,
    resolution.reason === 'stale' ? 'Plan review has changed.' : 'Invalid plan review decision.');
}

export function hostedPlanAccessBlock(context: HostedPlanningContext, plan: HostedPlanState, decision: PermissionDecision): string | undefined {
  return hostedPlanningStateBlock(context, 'exit') ??
    planningApprovalBlock({ ...decision, expectedVersion: plan.policyVersion }) ??
    (decision.action === 'ask' && decision.source === 'rule' ? 'Private plan access is no longer authorized.' : undefined);
}

/** Explicit review is trusted user intent, not an approval to implement.
 * Initialize the same private planning lifecycle used by EnterPlanMode.
 * Restricted or non-interactive runs remain read-only and cannot acquire
 * an interactive execution approval via a synthetic tool call. */
export function initializeExplicitHostedPlan(input: {
  runId: string; context: HostedPlanningContext; policy: { mode: PermissionMode; autoPolicies?: AutoPolicies }; decision: PermissionDecision;
}): HostedPlanState | undefined {
  const { context } = input;
  const m = context.metadata;
  if (m?.reviewBeforeExecution !== true || m.hostedPlan !== undefined ||
      !hostedPlanningSessionAvailable(context)) return undefined;
  const entryContext = { ...context, metadata: { ...m, reviewBeforeExecution: false } };
  const block = hostedPlanningTransitionBlock(entryContext, 'enter', input.policy, input.decision);
  if (block) return undefined;
  return createHostedPlan(input.runId, m.sessionId as string, input.decision.policyVersion);
}

/** Selection changes neither the plan document nor its approval. The host must
 * atomically persist only the selection while this exact review is pending. */
export function selectHostedPlanReviewMode(input: {
  runId: string; reviewId: string; context: HostedPlanningContext;
  review: {text: string; digest: string}; selection: unknown;
  policy: { mode: PermissionMode; autoPolicies?: AutoPolicies }; decision: PermissionDecision;
}): Rejected | {ok: true; interactionMode: PermissionMode} {
  if (input.selection !== 'manual' && input.selection !== 'auto' && input.selection !== 'bypass') return rejected('invalid','Invalid interaction mode.');
  let plan: HostedPlanState;
  try { plan = readHostedPlan(input.context.metadata?.hostedPlan,input.runId,input.context.metadata?.sessionId); }
  catch { return rejected('stale','Private plan identity or content changed.'); }
  if (plan.content !== input.review.text || reviewDigest(input.runId,input.reviewId,input.review.text) !== input.review.digest)
    return rejected('stale','Plan review has changed.');
  const block = hostedPlanningTransitionBlock(input.context,'exit',input.policy,input.decision,plan.policyVersion);
  return block ? rejected('stale',block) : {ok:true,interactionMode:input.selection};
}
