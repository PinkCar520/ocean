import React from 'react';
import { Box, Text } from 'ink';
import { cliColors } from '../design/tokens.js';
import { selectionMarker } from '../design/symbols.js';
import { stringWidth } from '../markdown/format.js';

export type SuggestionItem = { name: string; desc: string; path?: string; argNames?: readonly string[]; completionValue?: string; referenceKind?: 'file'|'agent'|'mcp_resource' };
export type CommandSuggestion = SuggestionItem;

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

/** Reference spacing with Ocean's accent foreground, focus marker and bold command name. */
export function PromptInputFooterSuggestions({ items, selected, columns, rows, variant = 'command', referenceStart = 0 }: {
  items: readonly SuggestionItem[]; selected: number; columns: number; rows: number;
  variant?: 'command' | 'reference'; referenceStart?: number;
}) {
  if (!items.length) return null;
  if (variant === 'reference') {
    const maxVisible = Math.min(10, Math.max(1, rows - 4));
    const start = Math.max(0, Math.min(Math.max(referenceStart, selected - maxVisible + 1), selected, Math.max(0, items.length - maxVisible)));
    const end = Math.min(start + maxVisible, items.length);
    return <Box flexDirection="column" marginTop={1} paddingLeft={2}>
      {items.slice(start,end).map((item,i) => {
        const focused = start + i === selected;
        return <Box key={item.name} backgroundColor={focused ? cliColors.selection : undefined} paddingX={1}>
          <Box width={Math.max(8, Math.min(columns - 14, 60))} flexShrink={0}>
            <Text wrap="truncate-end" color={focused ? cliColors.onAccent : cliColors.muted} bold={focused}>{selectionMarker(focused)}{item.name}</Text>
          </Box>
          <Box flexGrow={1} flexShrink={1}><Text wrap="truncate-end" color={focused ? cliColors.onAccent : undefined} dimColor={!focused}>{item.desc}</Text></Box>
        </Box>;
      })}
      {items.length > maxVisible && <Box paddingLeft={1} marginTop={0}><Text dimColor>
        {start > 0 ? ' ↑ ' : '   '}Showing {start + 1}-{end} of {items.length}{end < items.length ? ' ↓ ' : '   '}
      </Text></Box>}
    </Box>;
  }
  const nameWidth = commandSuggestionColumns(items, columns);
  const { start, end } = commandSuggestionWindow(items.length, selected, rows);
  return <Box flexDirection="column" paddingRight={2} justifyContent="flex-end">
    {items.slice(start, end).map((item, i) => {
      const focused = start + i === selected;
      const color = focused ? cliColors.accent : undefined;
      const { name, description } = formatCommandSuggestion(item, nameWidth, columns);
      return <Text key={item.name} wrap="truncate">
        <Text color={color}>{selectionMarker(focused)}</Text>
        <Text color={color} dimColor={!focused} bold={focused}>{name}</Text>
        <Text color={color} dimColor={!focused}>{description}</Text>
      </Text>;
    })}
  </Box>;
}
