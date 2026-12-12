import { createHash } from 'node:crypto';

/** Exact, run-bound revision identity; a newly submitted draft requires a new review id. */
export function reviewDigest(runId: string, id: string, text: string): string {
  return createHash('sha256').update(JSON.stringify([runId, id, text])).digest('hex');
}

export type PlanReviewResponse =
  | { status: 'dismissed' }
  | { status: 'answered'; answers: Record<string, unknown> };

export type PlanReviewDecision = 'approve' | 'revise' | 'cancel';
export type PlanReviewResolution =
  | { ok: true; decision: PlanReviewDecision }
  | { ok: false; reason: 'stale' | 'invalid' };

/** Core validates the exact pending revision and response. The durable host
 * must claim that same record atomically before applying the result. */
export function resolvePlanReview(input: {
  runId: string;
  reviewId: string;
  plan: { text: string; digest: string };
  reviewPending: boolean;
  planOnly: boolean;
  isSubagent: boolean;
  response: PlanReviewResponse;
}): PlanReviewResolution {
  const { runId, reviewId, plan, response } = input;
  if (!input.reviewPending || input.planOnly || input.isSubagent ||
      !plan.text.trim() || plan.digest !== reviewDigest(runId, reviewId, plan.text))
    return { ok: false, reason: 'stale' };
  if (response.status === 'dismissed') return { ok: true, decision: 'cancel' };
  const { answers } = response;
  const decision = answers.decision;
  if (answers.digest !== plan.digest || (decision !== 'approve' && decision !== 'revise') ||
      Object.keys(answers).some(key => !['digest', 'decision', 'feedback'].includes(key)) ||
      (decision === 'revise' ? typeof answers.feedback !== 'string' || !answers.feedback.trim() : answers.feedback !== undefined))
    return { ok: false, reason: 'invalid' };
  return { ok: true, decision };
}
