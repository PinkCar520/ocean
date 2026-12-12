import { createHash, randomUUID } from 'node:crypto';
import { RUN_INQUIRY_TOOL, planReviewSchema } from './run-inquiry';

export function reviewDigest(runId: string, id: string, text: string) {
  return createHash('sha256').update(JSON.stringify([runId, id, text])).digest('hex');
}

export function createPlanReview(runId: string, text: string) {
  if (!text.trim()) throw new Error('Cannot submit an empty plan for review.');
  const id = 'plan_' + randomUUID();
  const digest = reviewDigest(runId, id, text);
  const input = planReviewSchema.parse({ planReview: { text, digest }, inquiries: [] });
  return { id, name: RUN_INQUIRY_TOOL, input, idempotencyKey: id };
}
