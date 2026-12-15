import React from 'react';
import { Box, Text } from 'ink';
import { cliColors } from '../design/tokens.js';
import { cliSymbols, selectionMarker } from '../design/symbols.js';

export type SelectOption = { value: string | null; label: string; description: string };
export function moveFocus(index: number, delta: number, length: number): number {
  return length ? (index + delta + length) % length : 0;
}

export function CustomSelect({ options, focused, selected, visibleCount = 10 }: {
  options: readonly SelectOption[]; focused: number; selected: string | null; visibleCount?: number;
}) {
  const limit = Math.max(1, visibleCount);
  const start = Math.max(0, focused - limit + 1);
  const rows = options.slice(start, start + limit);
  const labelWidth = Math.max(0, ...rows.map(option => option.label.length));
  return <Box flexDirection="column">
    {rows.map((option, offset) => {
      const index = start + offset;
      const active = index === focused;
      const checked = option.value === selected;
      return <Box key={option.value === null ? 'default' : 'model:' + option.value}>
        <Text color={cliColors.accent}>{selectionMarker(active)}</Text>
        <Text color={active ? cliColors.accent : checked ? cliColors.success : undefined}>{index + 1}. {option.label}</Text>
        <Text color={cliColors.success}>{checked ? ' ' + cliSymbols.success : '  '}</Text>
        <Text dimColor>{' '.repeat(Math.max(1, labelWidth - option.label.length + 2))}</Text>
        <Box flexShrink={1}><Text dimColor wrap="wrap">{option.description}</Text></Box>
      </Box>;
    })}
    {options.length > limit && <Text dimColor>Showing {start + 1}-{start + rows.length} of {options.length} options</Text>}
  </Box>;
}
