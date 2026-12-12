import type { PermissionAction } from '../permission-policy.js';

/** Shared approval-time and execution-time authorization guard.
 * The host supplies live policy evidence, never a model assertion. */
export function planningApprovalBlock(input: {
  action: PermissionAction;
  policyVersion: string;
  expectedVersion?: string;
  managedRulesOnly?: boolean;
}): string | undefined {
  if (input.action === 'deny' || input.managedRulesOnly)
    return 'Plan mode transition denied by policy.';
  if (input.expectedVersion !== undefined && input.expectedVersion !== input.policyVersion)
    return 'Planning permission changed.';
  return undefined;
}
