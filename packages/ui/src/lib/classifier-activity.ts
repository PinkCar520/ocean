/**
 * Auto classifier observability (#206 phase 1): maps Gateway audit rows
 * (action = permission.auto_classifier, written by ToolExecutor) into
 * display events. Only verdict metadata is surfaced — never the user
 * request or tool input.
 */
export type ClassifierOutcome =
  | 'allow' | 'block' | 'fallback-ask'
  | 'shadow-allow' | 'shadow-block' | 'shadow-fallback';

export interface ClassifierEvent {
  id: string;
  at: string;
  toolName: string;
  outcome: ClassifierOutcome;
  shadow: boolean;
  /** Life-scene device turn verdict (docs/specs/olo-device.md). */
  lifeScene: boolean;
  reason: string;
  model?: string;
  latencyMs?: number;
  paused: boolean;
  consecutiveBlocks: number;
  totalBlocks: number;
  consecutiveNoVerdict: number;
}

const OUTCOMES = new Set<string>([
  'allow', 'block', 'fallback-ask', 'shadow-allow', 'shadow-block', 'shadow-fallback',
]);

export const CLASSIFIER_AUDIT_PATH =
  '/api/audit?action=permission.auto_classifier&limit=50';

export function parseClassifierEvents(payload: unknown): ClassifierEvent[] {
  const rows = (payload as { data?: unknown })?.data;
  if (!Array.isArray(rows)) return [];
  const events: ClassifierEvent[] = [];
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const r = row as Record<string, unknown>;
    const input = (r.inputJson ?? {}) as Record<string, unknown>;
    if (typeof input.outcome !== 'string' || !OUTCOMES.has(input.outcome)) continue;
    const outcome = input.outcome as ClassifierOutcome;
    events.push({
      id: String(r.id ?? ''),
      at: typeof r.createdAt === 'string' ? r.createdAt : '',
      toolName: typeof r.toolName === 'string' ? r.toolName
        : typeof input.toolName === 'string' ? input.toolName : '',
      outcome,
      shadow: outcome.startsWith('shadow-'),
      lifeScene: input.scene === 'olo-life',
      reason: typeof input.reason === 'string' ? input.reason : '',
      model: typeof input.model === 'string' ? input.model : undefined,
      latencyMs: typeof input.latencyMs === 'number' ? input.latencyMs : undefined,
      paused: input.paused === true,
      consecutiveBlocks: typeof input.consecutiveBlocks === 'number' ? input.consecutiveBlocks : 0,
      totalBlocks: typeof input.totalBlocks === 'number' ? input.totalBlocks : 0,
      consecutiveNoVerdict: typeof input.consecutiveNoVerdict === 'number' ? input.consecutiveNoVerdict : 0,
    });
  }
  return events;
}

/** Circuit-breaker state from the newest event (rows arrive desc). */
export function classifierPaused(events: ClassifierEvent[]): boolean {
  return events[0]?.paused ?? false;
}
