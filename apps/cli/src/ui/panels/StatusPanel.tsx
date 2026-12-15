import React, { useEffect, useRef, useState, type MutableRefObject } from 'react';
import { Box, Text } from 'ink';
import { useTerminalStdout as useStdout } from '../terminal/useTerminalStdout.js';
import { useOceanInput, type OceanInputHandler } from '../../hooks/useOceanInput.js';
import { cliColors } from '../design/tokens.js';
import { panelTabPresentation } from '../design/panelTab.js';
import { PanelFrame } from './PanelFrame.js';
import type { StatusField, StatusReport } from '../commands/statusReport.js';

/** Labels occupy one fixed column so every value starts on the same baseline. */
const labelWidth = 12;

function fieldColor(field: StatusField): string | undefined {
  if (field.tone === 'accent') return cliColors.accent;
  if (field.tone === 'muted') return cliColors.muted;
  return undefined;
}

interface StatusPanelProps {
  /** Live snapshot of the CLI state; refreshed in place as async facts resolve. */
  report: StatusReport;
  active?: boolean;
  inputRouter: MutableRefObject<OceanInputHandler | null>;
  onClose: () => void;
}

/**
 * `/status` panel: the same framed, tabbed surface as `/help`, but read-only
 * label/value rows instead of a browsable command list.
 */
export function StatusPanel({ report, active = true, inputRouter, onClose }: StatusPanelProps) {
  const { stdout } = useStdout();
  const [size, setSize] = useState(() => ({ columns: stdout.columns || 80, rows: stdout.rows || 24 }));
  useEffect(() => {
    const resize = () => setSize({ columns: stdout.columns || 80, rows: stdout.rows || 24 });
    stdout.on('resize', resize);
    return () => { stdout.off('resize', resize); };
  }, [stdout]);

  const [sectionIndex, setSectionIndex] = useState(0);
  const [scrollOffset, setScrollOffset] = useState(0);
  const indexRef = useRef(0);
  const section = report[sectionIndex] ?? report[0];
  const fields = section?.fields ?? [];

  // Each tab occupies its label plus two padding cells, with one cell between tabs.
  // Allow a wrapped tab row to consume vertical space rather than displacing rows.
  const tabColumns = Math.max(1, size.columns - 5);
  let tabRows = 1;
  let tabUsed = 0;
  for (const entry of report) {
    const width = Math.min(tabColumns, entry.title.length + 2);
    if (tabUsed && tabUsed + 1 + width > tabColumns) { tabRows++; tabUsed = 0; }
    tabUsed += (tabUsed ? 1 : 0) + width;
  }
  const listHeight = Math.max(1, Math.min(12, size.rows - 14 - (tabRows - 1)));
  const maxScrollStart = Math.max(0, fields.length - listHeight);
  const start = Math.min(scrollOffset, maxScrollStart);
  const end = Math.min(fields.length, start + listHeight);
  useEffect(() => {
    setScrollOffset(offset => Math.min(offset, maxScrollStart));
  }, [maxScrollStart]);
  const scroll = (amount: number) => {
    setScrollOffset(offset => Math.max(0, Math.min(maxScrollStart, Math.min(offset, maxScrollStart) + amount)));
  };
  const selectSection = (index: number) => {
    indexRef.current = index;
    setSectionIndex(index);
    setScrollOffset(0);
  };

  useOceanInput({
    inputRouter, isActive: active, multiline: false, killRing: false,
    onUp: () => scroll(-1),
    onDown: () => scroll(1),
    onEnter: () => true,
    onKey: (input, key) => {
      if (key.escape || (key.ctrl && input === 'c')) { onClose(); return true; }
      if (key.tab || key.leftArrow || key.rightArrow) {
        const direction = key.leftArrow || key.shift ? -1 : 1;
        selectSection((indexRef.current + direction + report.length) % report.length);
        return true;
      }
      if (key.pageDown || key.pageUp) {
        scroll(key.pageDown ? listHeight : -listHeight);
        return true;
      }
      // Only navigation keys reach the input hook; /status has no hidden buffer to edit.
      return !(key.upArrow || key.downArrow || (key.ctrl && (input === 'p' || input === 'n')));
    },
  });

  const textInset = 2;
  const footer = <Box paddingLeft={textInset} paddingRight={1} marginTop={1}>
    <Text dimColor>{fields.length > listHeight ? '↑/↓ Browse  ·  ' : ''}Tab Switch  ·  Esc Close</Text>
  </Box>;

  return <PanelFrame title="Status" columns={size.columns} footer={footer}>
    <Box paddingLeft={1} paddingRight={1} gap={1} flexWrap="wrap" marginBottom={1}>
      {report.map((entry, index) => {
        const tab = panelTabPresentation(entry.title, index === sectionIndex);
        return <Text key={entry.title} bold={tab.bold} color={tab.color} backgroundColor={tab.backgroundColor}>{tab.label}</Text>;
      })}
    </Box>
    <Box paddingLeft={textInset} paddingRight={1} marginBottom={1}>
      <Text bold>{section?.title ?? 'Status'}</Text>
    </Box>
    <Box flexDirection="column" paddingLeft={textInset}>
      {fields.slice(start, end).map(field => <Box key={field.label}>
        <Box width={labelWidth} flexShrink={0}>
          <Text color={cliColors.muted}>{field.label}</Text>
        </Box>
        <Box flexGrow={1} flexShrink={1} flexBasis={0} paddingRight={1}>
          <Text wrap="truncate-end" bold={field.tone !== 'muted'} color={fieldColor(field)}>{field.value}</Text>
        </Box>
      </Box>)}
      {fields.length === 0 && <Text dimColor>No status available</Text>}
    </Box>
    {fields.length > listHeight && <Box paddingLeft={textInset} paddingRight={1}>
      <Text dimColor>Showing {start + 1}–{end} of {fields.length}</Text>
    </Box>}
  </PanelFrame>;
}
