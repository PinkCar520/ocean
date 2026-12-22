/**
 * Generic audit view (A10): maps Gateway audit rows (GET /api/audit,
 * own rows only) into display events. Metadata caliber only — action,
 * tool, authorization and timestamps; inputJson content is never
 * surfaced beyond a short argsHash prefix when present.
 */
export interface AuditEvent {
  id: string;
  at: string;
  action: string;
  toolName?: string;
  authorization?: string;
  argsHashPrefix?: string;
}

export const AUDIT_PATH = '/api/audit?limit=50';

export function parseAuditEvents(payload: unknown): AuditEvent[] {
  const rows = (payload as { data?: unknown })?.data;
  if (!Array.isArray(rows)) return [];
  const events: AuditEvent[] = [];
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const r = row as Record<string, unknown>;
    if (typeof r.action !== 'string' || !r.action) continue;
    const input = (r.inputJson ?? {}) as Record<string, unknown>;
    events.push({
      id: String(r.id ?? ''),
      at: typeof r.createdAt === 'string' ? r.createdAt : '',
      action: r.action,
      toolName: typeof r.toolName === 'string' && r.toolName ? r.toolName : undefined,
      authorization: typeof r.authorization === 'string' && r.authorization
        ? r.authorization : undefined,
      argsHashPrefix: typeof input.argsHash === 'string'
        ? input.argsHash.slice(0, 12) : undefined,
    });
  }
  return events;
}

/** Action filter groups shown in the audit view. */
export const AUDIT_FILTERS = [
  'all', 'tool.execute', 'permission.settings_updated', 'permission.rule_added',
  'permission.auto_classifier', 'local.tool_execution', 'local.approval', 'local.run',
] as const;
export type AuditFilter = typeof AUDIT_FILTERS[number];

export function filterAuditEvents(events: AuditEvent[], filter: AuditFilter): AuditEvent[] {
  return filter === 'all' ? events : events.filter(event => event.action === filter);
}
