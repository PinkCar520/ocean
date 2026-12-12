import React from 'react';
import { Box, Text } from 'ink';
import { useTerminalStdout as useStdout } from '../terminal/useTerminalStdout.js';
import { cliColors } from '../design/tokens.js';
import { selectionMarker } from '../design/symbols.js';
import { searchPrompts } from '../../hooks/useHistorySearch.js';
import wrapAnsi from 'wrap-ansi';
import { CursorText } from '../terminal/CursorText.js';

export function HistorySearchDialog({ query, offset = query.length, entries, index, active = true }: {
  query: string; offset?: number; active?: boolean; entries: readonly string[]; index: number;
}) {
  const { stdout } = useStdout();
  const matches = searchPrompts(entries, query);
  const count = Math.max(1, Math.min(10, (stdout.rows || 24) - 12));
  const start = Math.max(0, index - count + 1);
  const wide = (stdout.columns || 80) >= 100;
  const previewWidth = Math.max(12, wide ? Math.floor((stdout.columns || 80) / 2) - 6 : (stdout.columns || 80) - 6);
  const preview = matches[index] ? wrapAnsi(matches[index], previewWidth, { hard: true, trim: false }).split('\n') : [];
  return <Box flexDirection="column">
    <Text bold color={cliColors.permission}>Search prompts</Text>
    <Box><Text>Filter history: </Text><CursorText value={query} offset={offset} columns={Math.max(2, (stdout.columns || 80) - 17)} active={active} maxLines={3} /></Box>
    <Box flexDirection={wide ? 'row' : 'column'} marginY={1}>
    <Box flexDirection="column" width={wide ? '50%' : '100%'} flexShrink={0}>
      {matches.slice(start, start + count).map((value, i) => <Text key={start + i} wrap="truncate-end" color={start + i === index ? cliColors.accent : undefined}>{selectionMarker(start + i === index)}{value.replace(/\s+/g, ' ')}</Text>)}
      {!matches.length && <Text dimColor>{query ? 'No matching prompts' : 'No history yet'}</Text>}
      {matches.length > count && <Text dimColor>Showing {start + 1}-{Math.min(start + count, matches.length)} of {matches.length}</Text>}
    </Box>
    {matches[index] && <Box flexDirection="column" width={wide ? '50%' : '100%'} borderStyle="round" borderDimColor paddingX={1}>
      <Text dimColor>Preview</Text>
      {preview.slice(0, 6).map((line, i) => <Text key={i} dimColor>{line}</Text>)}
      {preview.length > 6 && <Text dimColor>… +{preview.length - 6} more lines</Text>}
    </Box>}
    </Box>
    <Text dimColor italic>↑/↓ or Ctrl+R to navigate · Enter to use · Esc to cancel</Text>
  </Box>;
}
