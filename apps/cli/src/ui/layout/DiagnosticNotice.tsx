import React from 'react';
import { Box, Text } from 'ink';
import { basename, dirname } from 'node:path';
import { stringWidth } from '../markdown/format.js';
import { diagnosticStatus } from '../../observability/diagnosticPaths.js';
import { cliColors } from '../design/tokens.js';

function compactPath(path: string) {
  const parent = basename(dirname(path));
  return parent && parent !== '.' ? `…/${parent}/${basename(path)}` : `…/${basename(path)}`;
}

function diagnosticLabel(kind: 'metadata' | 'sensitive') {
  return kind === 'sensitive' ? 'Sensitive' : 'Debug';
}

function diagnosticDetail(kind: 'metadata' | 'sensitive', path: string | undefined, columns: number) {
  if (!path) return ': unavailable';
  const prefix = `● ${diagnosticLabel(kind)}: `;
  for (const candidate of [compactPath(path), `…/${basename(path)}`]) {
    if (stringWidth(prefix + candidate) <= columns) return ': ' + candidate;
  }
  return '';
}

export function DiagnosticNotice({columns}: {rows:number; columns:number}) {
  const entries = diagnosticStatus();
  if (!entries.length) return null;
  return (
    <Box flexDirection="column" alignItems="flex-start" width={Math.max(1, columns)}>
      {entries.map(({kind, path}) => {
        const sensitive = kind === 'sensitive';
        const label = diagnosticLabel(kind);
        const color = path ? (sensitive ? cliColors.warning : cliColors.success) : cliColors.danger;
        const detail = diagnosticDetail(kind, path, columns);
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
  const entries = diagnosticStatus();
  if (!enabled || !entries.length) return <>{children}</>;
  const preferredWidth = Math.max(24, ...entries.map(({kind, path}) =>
    stringWidth(`● ${diagnosticLabel(kind)}: ${path ? compactPath(path) : 'unavailable'}`)));
  const noticeColumns = Math.max(1, Math.min(columns, 72, preferredWidth));
  if (columns < Math.max(100, noticeColumns + 46)) {
    // A side-by-side header would squeeze the logo, workspace and status fields.
    // Keep the compact notice above them and aligned to the right instead.
    return (
      <Box flexDirection="column">
        <Box alignSelf="flex-end" width={noticeColumns}>
          <DiagnosticNotice rows={rows} columns={noticeColumns} />
        </Box>
        {children}
      </Box>
    );
  }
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
