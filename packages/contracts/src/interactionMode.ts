/** Public choices. Existing hosts still persist their policy identifiers. */
export const interactionModes = ['Manual', 'Auto'] as const;
export type InteractionMode = typeof interactionModes[number];

export function selectedPolicy(input: string) {
  switch (input.trim().toLowerCase()) {
    case 'manual': return 'default';
    case 'auto': return 'auto';
    default: return undefined;
  }
}

/** Never present a legacy unrestricted configuration as ordinary Auto. */
export function policyLabel(mode: string): string {
  switch (mode) {
    case 'default': return 'Manual';
    case 'auto': return 'Auto';
    case 'acceptEdits': return 'Auto (legacy edits)';
    case 'plan': return 'Planning (read-only)';
    case 'dontAsk': return 'Auto (non-interactive)';
    case 'bypassPermissions': return 'Auto (bypass enabled)';
    default: return 'Unknown';
  }
}
