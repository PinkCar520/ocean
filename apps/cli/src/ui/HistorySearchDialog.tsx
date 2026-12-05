import React from 'react';
import { Box, Text, useStdout } from 'ink';
import { cliColors } from './design/tokens.js';
import { selectionMarker } from './design/symbols.js';
import { searchPrompts } from '../hooks/useHistorySearch.js';

export function HistorySearchDialog({ query, entries, index }: {
  query: string; entries: readonly string[]; index: number;
}) {
  const { stdout } = useStdout();
  const matches = searchPrompts(entries, query);
  const count = Math.max(1, Math.min(10, (stdout.rows || 24) - 12));
  const start = Math.max(0, index - count + 1);
  return <Box flexDirection="column">
    <Text bold color={cliColors.permission}>Search prompts</Text>
    <Text>Filter history: {query}<Text inverse> </Text></Text>
    <Box marginY={1} flexDirection="column">
      {matches.slice(start, start + count).map((value, i) => <Text key={start + i} wrap="truncate-end" color={start + i === index ? cliColors.accent : undefined}>{selectionMarker(start + i === index)}{value.replace(/\s+/g, ' ')}</Text>)}
      {!matches.length && <Text dimColor>{query ? 'No matching prompts' : 'No history yet'}</Text>}
      {matches.length > count && <Text dimColor>Showing {start + 1}-{Math.min(start + count, matches.length)} of {matches.length}</Text>}
    </Box>
    {matches[index] && <Box flexDirection="column" marginBottom={1}>
      <Text dimColor>Preview</Text>
      <Text>{matches[index].split('\n').slice(0, 6).join('\n').slice(0, 800)}</Text>
    </Box>}
    <Text dimColor italic>↑/↓ or Ctrl+R to navigate · Enter to use · Esc to cancel</Text>
  </Box>;
}
