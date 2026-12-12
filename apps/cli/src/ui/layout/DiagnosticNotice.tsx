import React from 'react';
import { Box, Text } from 'ink';
import { basename } from 'node:path';
import { diagnosticStatus } from '../../observability/diagnosticPaths.js';
import { cliColors } from '../design/tokens.js';

export function DiagnosticNotice({columns}: {rows:number; columns:number}) {
  const entries = diagnosticStatus();
  if (!entries.length) return null;
  return (
    <Box flexDirection="column" alignItems="flex-start" width={Math.max(1, columns)}>
      {entries.map(({kind, path}) => {
        const sensitive = kind === 'sensitive';
        const label = sensitive ? 'Sensitive' : 'Debug';
        const color = path ? (sensitive ? cliColors.warning : cliColors.success) : cliColors.danger;
        const detail = !path ? ': unavailable' : columns >= 24 ? `: …/${basename(path)}` : '';
        return (
          <Text key={kind} wrap="truncate-end" color={cliColors.muted}>
            <Text color={color}>{path ? '●' : '○'}</Text>{` ${label}${detail}`}
          </Text>
        );
      })}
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
  if (!enabled || !diagnosticStatus().length) return <>{children}</>;
  if (columns < 100) {
    // A side-by-side header would squeeze the logo, workspace and status fields.
    // Keep the compact notice above them and aligned to the right instead.
    return (
      <Box flexDirection="column">
        <Box alignSelf="flex-end" width={Math.min(columns, 34)}>
          <DiagnosticNotice rows={rows} columns={Math.min(columns, 34)} />
        </Box>
        {children}
      </Box>
    );
  }
  const noticeColumns = Math.min(34, Math.floor(columns * 0.35));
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
