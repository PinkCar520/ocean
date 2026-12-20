/** Public choices; these are also the persisted policy identifiers. */
export const interactionModes = ['Manual', 'Auto', 'Bypass'] as const;
export type InteractionMode = typeof interactionModes[number];

export function selectedPolicy(input: string) {
  switch (input.trim().toLowerCase()) {
    case 'manual': return 'manual';
    case 'auto': return 'auto';
    case 'bypass': return 'bypass';
    default: return undefined;
  }
}

export function policyLabel(mode: string): string {
  switch (mode) {
    case 'manual': return 'Manual';
    case 'auto': return 'Auto';
    case 'bypass': return 'Bypass';
    default: return 'Unknown';
  }
}
