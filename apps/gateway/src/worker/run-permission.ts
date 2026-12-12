import type { PermissionDecision } from '@ocean/core';

/** Run metadata is caller-controlled. It may restrict, never elevate a Host decision. */
export function restrictRunDecision(host: PermissionDecision, selection: unknown): PermissionDecision {
  if (selection === undefined) return host;
  // A legacy unrestricted configuration must never masquerade as ordinary Auto.
  if (selection === 'auto' && host.ruleId !== 'mode:bypassPermissions') return host;
  if (selection !== 'manual' && selection !== 'auto') return { ...host, action: 'deny', source: 'invalid', reason: 'Invalid Run permission selection.' };
  if (host.action !== 'allow' || host.source !== 'mode' || !host.ruleId?.startsWith('mode:')) return host;
  return { ...host, action: 'ask', source: 'mode', ruleId: 'mode:' + selection, reason: 'This interaction requires confirmation for automatic Host grants.' };
}
