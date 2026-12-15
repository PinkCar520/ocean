import type { ToolAuthorization, ToolPolicyContext } from '@ocean/core';
import { PermissionService } from '../skill/permission.service';

/** Gateway's existing layered policy is authoritative for shared Tool Runtime. */
export function createGatewayToolAuthorization(
  permissions: PermissionService,
  workspace?: string,
  approve?: (context: ToolPolicyContext) => Promise<boolean>,
  /** User's original request text (never model reasoning or tool output). */
  userRequest?: string | (() => string | undefined),
): ToolAuthorization {
  return {
    evaluate: async context => (await permissions.resolveAutoDecision(
      context.toolName, workspace, context.input, {
        sessionKey: context.runId,
        userRequest: typeof userRequest === 'function' ? userRequest() : userRequest,
      },
    )).action,
    policyVersion: async () => permissions.getPolicyVersion(workspace),
    approve,
  };
}
