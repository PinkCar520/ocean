import React from 'react';
import { Box, Text } from 'ink';
import { cliColors } from './design/tokens.js';
import { selectionMarker } from './design/symbols.js';
import { stringWidth } from './markdown/format.js';

export type CommandSuggestion = { name: string; desc: string };

/** Reference PromptInputFooterSuggestions: terminal cells, not JS string length. */
export function truncateToWidth(text: string, maxWidth: number): string {
  if (maxWidth <= 0) return '';
  if (stringWidth(text) <= maxWidth) return text;
  if (maxWidth <= 1) return '…';
  let width = 0;
  let result = '';
  for (const { segment } of new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text)) {
    const segmentWidth = stringWidth(segment);
    if (width + segmentWidth > maxWidth - 1) break;
    result += segment;
    width += segmentWidth;
  }
  return result + '…';
}

export function commandSuggestionWindow(count: number, selected: number, rows: number) {
  const maxVisible = Math.min(6, Math.max(1, rows - 3));
  const start = Math.max(0, Math.min(selected - Math.floor(maxVisible / 2), count - maxVisible));
  return { start, end: Math.min(start + maxVisible, count) };
}

export function commandSuggestionColumns(items: readonly CommandSuggestion[], columns: number): number {
  return Math.max(0, Math.min(Math.max(0, ...items.map(item => stringWidth(item.name))) + 5, Math.floor(columns * 0.4)));
}

export function formatCommandSuggestion(item: CommandSuggestion, nameWidth: number, columns: number) {
  const name = truncateToWidth(item.name, Math.max(0, nameWidth - 2));
  return {
    name: name + ' '.repeat(Math.max(0, nameWidth - stringWidth(name))),
    description: truncateToWidth(item.desc.replace(/\s+/g, ' '), Math.max(0, columns - nameWidth - 4)),
  };
}

/** Reference spacing with Ocean's shared selection tokens, focus marker and bold command name. */
export function PromptInputFooterSuggestions({ items, selected, columns, rows }: {
  items: readonly CommandSuggestion[]; selected: number; columns: number; rows: number;
}) {
  if (!items.length) return null;
  const nameWidth = commandSuggestionColumns(items, columns);
  const { start, end } = commandSuggestionWindow(items.length, selected, rows);
  return <Box flexDirection="column" paddingRight={2} justifyContent="flex-end">
    {items.slice(start, end).map((item, i) => {
      const focused = start + i === selected;
      const color = focused ? cliColors.onAccent : undefined;
      const { name, description } = formatCommandSuggestion(item, nameWidth, columns);
      const tail = ' '.repeat(Math.max(0, columns - 4 - stringWidth(name) - stringWidth(description)));
      return <Text key={item.name} wrap="truncate" backgroundColor={focused ? cliColors.selection : undefined}>
        <Text color={color}>{selectionMarker(focused)}</Text>
        <Text color={color} dimColor={!focused} bold={focused}>{name}</Text>
        <Text color={color} dimColor={!focused}>{description}{focused ? tail : ''}</Text>
      </Text>;
    })}
  </Box>;
}
