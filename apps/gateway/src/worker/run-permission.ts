import { isPermissionMode } from '../skill/permission.service';
import type { PermissionMode } from '../skill/permission.types';

/**
 * The session permission mode stamped onto a Run by the server
 * (RunService.createInTransaction from Session.permissionMode, the plan
 * review mode endpoint, or inherited by a subagent from its parent).
 * Client-supplied metadata never carries a trusted source marker, so a
 * forged interactionMode without one is ignored.
 */
export type InteractionModeSource = 'session' | 'plan-review' | 'subagent';

export function runInteractionMode(metadata: unknown): PermissionMode | undefined {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return undefined;
  const { interactionMode, interactionModeSource } = metadata as Record<string, unknown>;
  if (interactionModeSource !== 'session' && interactionModeSource !== 'plan-review'
    && interactionModeSource !== 'subagent') return undefined;
  return isPermissionMode(interactionMode) ? interactionMode : undefined;
}
