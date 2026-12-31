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

/**
 * Life-scene conservative profile (docs/specs/olo-device.md), stamped by the
 * server at OLO turn creation together with productProfile='olo'.
 * Both markers are required and client metadata carrying either one
 * is stripped at Run creation, so a forged profile cannot narrow or
 * widen another Run's permission chain.
 */
export function isLifeConservativeRun(metadata: unknown): boolean {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return false;
  const { productProfile, lifePermissionProfile } = metadata as Record<string, unknown>;
  return productProfile === 'olo' && lifePermissionProfile === 'conservative';
}
