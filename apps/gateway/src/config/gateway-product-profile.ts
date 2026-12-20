import { runToolNamesSchema } from '@ocean/contracts';
import { oloAgentBinding } from './olo-agent-binding';

/** Operator-owned, optional ceiling for the shared Gateway deployment.
 * It is not a client-selected identity or an authorization grant.
 * Unset preserves existing behavior; [] disables every tool.
 */
export function gatewayProductToolNames(env: Record<string, unknown> = process.env): string[] | undefined {
  const raw = env.OCEAN_GATEWAY_TOOL_NAMES;
  if (raw === undefined) return undefined;
  if (typeof raw !== 'string') throw new Error('Invalid OCEAN_GATEWAY_TOOL_NAMES; expected a JSON array of tool names.');
  try {
    return runToolNamesSchema.parse(JSON.parse(raw));
  } catch {
    throw new Error('Invalid OCEAN_GATEWAY_TOOL_NAMES; expected a JSON array of tool names.');
  }
}

export function validateGatewayProductConfig(config: Record<string, unknown>): Record<string, unknown> {
  gatewayProductToolNames(config);
  oloAgentBinding(config);
  return config;
}

/** A product/Host ceiling can only narrow an existing Run selection. */
export function intersectGatewayToolNames(requested: string[] | undefined, ceiling = gatewayProductToolNames()): string[] | undefined {
  if (ceiling === undefined) return requested;
  if (requested === undefined) return [...ceiling];
  const allowed = new Set(ceiling);
  return requested.filter(name => allowed.has(name));
}

/**
 * Planning is unrestricted when there is no tool ceiling, or when the
 * ceiling explicitly carries the system planning tools (chat context
 * groups append them; see tool-groups SYSTEM_GROUP_TOOL_NAMES).
 * A bare non-empty ceiling from an explicit API toolNames selection
 * without EnterPlanMode remains a restriction.
 */
export function planningUnrestricted(
  ceiling: string[] | undefined,
): boolean {
  return ceiling === undefined || ceiling.includes('EnterPlanMode');
}

// The host supplies the deployment ceiling; Core defines the planning restriction.
export { planningToolScope } from '@ocean/core';
