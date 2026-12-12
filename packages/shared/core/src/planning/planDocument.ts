/** Shared native and durable private plan document constraints. */
export const MAX_PLAN_BYTES = 16000;

export function validatePlanContent(content: string): void {
  if (typeof content !== 'string' || content.includes('\0') || Buffer.byteLength(content) > MAX_PLAN_BYTES)
    throw new Error('Plan must be UTF-8 text of at most 16000 bytes.');
}

export function replacePlanText(content: string, oldText: string, newText: string, replaceAll = false): string {
  if (!oldText) throw new Error('Exact plan edit is missing or ambiguous.');
  const occurrences = content.split(oldText).length - 1;
  if (!occurrences || (occurrences > 1 && !replaceAll)) throw new Error('Exact plan edit is missing or ambiguous.');
  const next = replaceAll ? content.split(oldText).join(newText) : content.replace(oldText, () => newText);
  validatePlanContent(next);
  return next;
}
