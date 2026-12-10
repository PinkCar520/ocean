/** Single-column terminal glyphs; selection remains visible without color. */
export const cliSymbols = {
  selection: '❯',
  assistant: '▸',
  success: '✓',
  inactive: '○',
  warning: '⚠',
  danger: '✗',
  working: '◐',
  search: '⌕',
  rule: '─',
  cursor: '▊',
} as const;
export const OCEAN_ICON = ['   ░▄████▄░', '  ▓██▓██▓██▓', '   ▀██  ██▀'].join('\n');

export function selectionMarker(selected: boolean): string {
  return selected ? cliSymbols.selection + ' ' : '  ';
}

export function terminalRule(columns: number): string {
  return cliSymbols.rule.repeat(Math.max(1, Math.floor(columns) - 1));
}

export const cliHints = {
  select: '↑/↓ to navigate · Enter to confirm · Esc to cancel',
  approval: 'Use ↑/↓ to choose, Enter to confirm, Esc to deny.',
  auth: 'Use arrow keys to select, Enter to confirm · Esc to exit',
} as const;
