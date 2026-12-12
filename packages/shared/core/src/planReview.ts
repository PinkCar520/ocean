import { createHash } from 'node:crypto';

/** Exact, run-bound revision identity; a newly submitted draft requires a new review id. */
export function reviewDigest(runId: string, id: string, text: string): string {
  return createHash('sha256').update(JSON.stringify([runId, id, text])).digest('hex');
}
