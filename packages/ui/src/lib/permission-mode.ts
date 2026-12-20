/**
 * Permission mode single source of truth (#2): the settings page mode is
 * the default for new sessions; creating a session stamps it onto the
 * session row, and switching inside a session PATCHes that row. The
 * composer derives: explicit in-session selection, then the session's
 * stamped mode, then the host-provided default (settings value).
 * Plan-review mode is a separate transient and never writes back here.
 */
export type PermissionMode = 'manual' | 'auto' | 'bypass';

export function parsePermissionMode(value: unknown): PermissionMode | undefined {
  return value === 'manual' || value === 'auto' || value === 'bypass' ? value : undefined;
}

export function derivePermissionMode(input: {
  /** In-session selection for the active scope, if the user switched. */
  selection?: string | null;
  /** Mode stamped on the conversation row (null = unstamped legacy row). */
  conversationMode?: string | null;
  /** Settings-page default handed in by the host. */
  initialMode?: string | null;
}): PermissionMode {
  return parsePermissionMode(input.selection)
    ?? parsePermissionMode(input.conversationMode)
    ?? parsePermissionMode(input.initialMode)
    ?? 'auto';
}
