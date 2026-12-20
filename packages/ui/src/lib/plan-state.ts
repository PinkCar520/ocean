/**
 * Plan-state projection for the composer marker (#14).
 * Planning is active after a successful EnterPlanMode tool call and
 * until ExitPlanMode succeeds (approval or exit) or a plan review is
 * pending. Derived from message tool parts so cloud and local share
 * one口径; the marker is a system component, never model-rendered.
 */
export function isPlanningActive(
  messages: Array<{ role: string; parts?: unknown[] }>,
  planReviewPending: boolean,
): boolean {
  if (planReviewPending) return true;
  let planning = false;
  for (const message of messages) {
    if (message.role !== 'assistant' || !Array.isArray(message.parts)) continue;
    for (const raw of message.parts) {
      const part = raw as Record<string, unknown>;
      const type = typeof part.type === 'string' ? part.type : '';
      if (!(type === 'tool-invocation' || type === 'dynamic-tool' || type.startsWith('tool-'))) continue;
      const toolName = String(part.toolName ?? type.replace(/^tool-/, ''));
      if (toolName !== 'EnterPlanMode' && toolName !== 'ExitPlanMode') continue;
      const output = (part.output ?? part.result ?? {}) as Record<string, unknown>;
      const state = String(part.state ?? '');
      const failed = state === 'output-error' || output?.isError === true || output?.error != null;
      const done = state === 'output-available' || part.output != null || part.result != null;
      if (!done || failed) continue;
      planning = toolName === 'EnterPlanMode';
    }
  }
  return planning;
}
