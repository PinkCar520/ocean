import { randomUUID } from 'node:crypto';
import { reviewDigest } from '@ocean/core';
export { reviewDigest } from '@ocean/core';
import { RUN_INQUIRY_TOOL, planReviewSchema } from './run-inquiry';

export function createPlanReview(runId: string, text: string, reviewId?: string) {
  if (!text.trim()) throw new Error('Cannot submit an empty plan for review.');
  const id = reviewId ?? ('plan_' + randomUUID());
  const digest = reviewDigest(runId, id, text);
  const input = planReviewSchema.parse({ planReview: { text, digest }, inquiries: [] });
  return { id, name: RUN_INQUIRY_TOOL, input, idempotencyKey: id };
}
