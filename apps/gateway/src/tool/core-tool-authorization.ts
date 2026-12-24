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
  /** Host session identity for the classifier breaker (issue 6: the
   * counters are session-scoped in DB, shared with the Worker, which
   * keys by the Run's session id). Defaults to the run id when the
   * host has no session, matching the Worker's fallback. */
  sessionKey?: string,
): ToolAuthorization {
  return {
    evaluate: async context => (await permissions.resolveAutoDecision(
      userId, context.toolName, context.input, {
        sessionKey: sessionKey ?? context.runId,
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
