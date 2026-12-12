import React from 'react';
import { Box, Text } from 'ink';
import { diagnosticPaths } from '../../observability/diagnosticPaths.js';
import { stringWidth } from '../markdown/format.js';
import { cliColors } from '../design/tokens.js';

export function DiagnosticNotice({rows, columns}: {rows:number; columns:number}) {
  const notices = diagnosticPaths();
  if (!notices) return null;
  const lines = notices.split('\n').reduce(
    (n, line) => n + Math.ceil(stringWidth(line) / Math.max(1, columns)), 0);
  if (rows >= 20 && lines <= (rows >= 28 ? 6 : 4)) {
    return <Text wrap="wrap">{notices}</Text>;
  }
  return (
    <Box flexDirection="column">
      <Text wrap="wrap" color={cliColors.muted}>Diagnostics · /debug paths</Text>
      {notices.includes('[Sensitive diagnostics]') && (
        <Text wrap="wrap" color={cliColors.warning}>Sensitive diagnostics · Review before sharing</Text>
      )}
    </Box>
  );
}

/** Keep debug metadata in the fixed header, without reserving space in normal sessions. */
export function DiagnosticHeader({enabled, rows, columns, children}: {
  enabled: boolean;
  rows: number;
  columns: number;
  children: React.ReactNode;
}) {
  if (!enabled || !diagnosticPaths()) return <>{children}</>;
  if (columns < 100) {
    // A side-by-side header would squeeze the logo, workspace and status fields.
    // Keep the compact notice above them and aligned to the right instead.
    return (
      <Box flexDirection="column">
        <Box alignSelf="flex-end" width={Math.min(columns, 52)}>
          <DiagnosticNotice rows={Math.min(rows, 19)} columns={Math.min(columns, 52)} />
        </Box>
        {children}
      </Box>
    );
  }
  const noticeColumns = Math.floor(columns * 0.55);
  return (
    <Box width="100%" alignItems="flex-start">
      <Box flexGrow={1} flexBasis={0} minWidth={0} flexDirection="column">
        {children}
      </Box>
      <Box width={noticeColumns} flexShrink={0} marginLeft={2} paddingTop={1} flexDirection="column">
        <DiagnosticNotice rows={rows} columns={noticeColumns} />
      </Box>
    </Box>
  );
}
