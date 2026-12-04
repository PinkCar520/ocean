/** Terminal roles derived from the Ocean shared UI primary (20 86% 50%).
 * Keep ordinary text on the terminal's native foreground; do not paint a background.
 * Ink/Chalk negotiate the terminal color level, including ANSI fallback.
 */
export const OCEAN_BRAND = '#ED5B12';
export const cliColors = {
  brand: OCEAN_BRAND,
  accent: OCEAN_BRAND,
  onAccent: 'black',
  muted: 'gray',
  success: 'green',
  warning: 'yellow',
  danger: 'red',
  info: 'cyan',
  foreground: undefined,
} as const;
