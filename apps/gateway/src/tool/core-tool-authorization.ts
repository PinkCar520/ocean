import type { ToolAuthorization, ToolPolicyContext } from '@ocean/core';
import { PermissionService } from '../skill/permission.service';
import type { PermissionMode } from '../skill/permission.types';

/** Gateway's per-user layered policy is authoritative for shared Tool Runtime. */
export function createGatewayToolAuthorization(
  permissions: PermissionService,
  userId: string,
  approve?: (context: ToolPolicyContext) => Promise<boolean>,
  /** User's original request text (never model reasoning or tool output). */
  userRequest?: string | (() => string | undefined),
  sessionMode?: PermissionMode,
): ToolAuthorization {
  return {
    evaluate: async context => (await permissions.resolveAutoDecision(
      userId, context.toolName, context.input, {
        sessionKey: context.runId,
        sessionMode,
        userRequest: typeof userRequest === 'function' ? userRequest() : userRequest,
      },
    )).action,
    policyVersion: async () => {
      await permissions.ensureUserPolicy(userId);
      return permissions.getPolicyVersion(userId, sessionMode);
    },
    approve,
  };
}
