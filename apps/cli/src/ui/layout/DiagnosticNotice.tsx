import React from 'react';
import { Box, Text } from 'ink';
import { basename } from 'node:path';
import { diagnosticFileUri } from '../../observability/diagnosticFileLink.js';
import { createHyperlink } from '../../utils/hyperlink.js';
import { supportsHyperlinks } from '../../utils/supports-hyperlinks.js';
import { stringWidth } from '../markdown/format.js';
import { diagnosticStatus } from '../../observability/diagnosticPaths.js';
import { cliColors } from '../design/tokens.js';

function diagnosticLabel(kind: 'metadata' | 'sensitive') {
  return kind === 'sensitive' ? 'Sensitive' : 'Debug';
}

export function DiagnosticNotice({columns, hyperlinks = supportsHyperlinks()}: {
  rows: number;
  columns: number;
  hyperlinks?: boolean;
}) {
  const entries = diagnosticStatus();
  if (!entries.length) return null;
  return (
    <Box flexDirection="column" alignItems="flex-start" width={Math.max(1, columns)}>
      {entries.map(({kind, path, filePath}) => {
        const sensitive = kind === 'sensitive';
        const label = diagnosticLabel(kind);
        const color = path ? (sensitive ? cliColors.warning : cliColors.success) : cliColors.danger;
        const filename = path ? basename(path) : 'unavailable';
        const showFilename = stringWidth(`● ${label}: ${filename}`) <= columns;
        const uri = filePath ? diagnosticFileUri(filePath) : undefined;
        const linked = !!uri && hyperlinks;
        return (
          <Text key={kind} wrap="truncate-end" color={cliColors.muted}>
            <Text color={color}>{path ? '●' : '○'}</Text>{` ${label}`}
            {!path ? ': unavailable' : showFilename && (
              <Text>{': '}<Text color={linked ? cliColors.info : cliColors.muted} underline={linked}>
                {linked && uri ? createHyperlink(uri, filename, {supportsHyperlinks: true}) : filename}
              </Text></Text>
            )}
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
    stringWidth(`● ${diagnosticLabel(kind)}: ${path ? basename(path) : 'unavailable'}`)));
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
