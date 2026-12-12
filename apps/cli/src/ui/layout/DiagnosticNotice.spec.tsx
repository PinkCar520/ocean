import React from 'react';
import { Box, Text, renderToString } from 'ink';
import { it, expect, vi } from 'vitest';
import { announceDiagnostics } from '../../observability/diagnosticPaths.js';
import { diagnosticCommand } from '../../observability/debugLog.js';
import { DiagnosticHeader, DiagnosticNotice } from './DiagnosticNotice.js';

it('mirrors both startup notices in the fixed frame and retains full paths on small screens', () => {
  const frame = (rows:number) => renderToString(<DiagnosticNotice rows={rows} columns={120}/>, {columns:120});
  expect(frame(24).trim()).toBe('');
  const header = (columns: number, enabled = true) => renderToString(
    <DiagnosticHeader enabled={enabled} rows={32} columns={columns}>
      <Box paddingTop={1}><Text>Ocean Code</Text></Box>
    </DiagnosticHeader>, {columns},
  );
  expect(header(160)).not.toContain('Diagnostics');
  const stderr = vi.spyOn(console, 'error').mockImplementation(()=>{});
  try {
    announceDiagnostics('metadata','/tmp/debug.jsonl');
    expect(frame(24)).not.toContain('Sensitive');
    announceDiagnostics('sensitive','/tmp/content.jsonl');
    expect(stderr).toHaveBeenCalledTimes(2);
    expect(frame(24)).toContain('/tmp/debug.jsonl');
    expect(frame(24)).toContain('/tmp/content.jsonl');
    expect(frame(24)).toContain('secrets');
    expect(frame(14)).toContain('/debug paths');
    const wide = header(160);
    const titleLine = wide.split('\n').find(line => line.includes('Ocean Code'))!;
    expect(titleLine).toContain('[Diagnostics]');
    expect(titleLine.indexOf('[Diagnostics]')).toBeGreaterThan(60);
    expect(wide).toContain('/tmp/content.jsonl');
    expect(wide).toContain('secrets');
    const narrow = header(80);
    expect(narrow).toContain('/debug paths');
    expect(narrow).toContain('Sensitive diagnostics');
    expect(narrow.indexOf('Diagnostics')).toBeLessThan(narrow.indexOf('Ocean Code'));
    expect(header(160, false)).not.toContain('Diagnostics');
    expect(diagnosticCommand('paths','test')).toBe(stderr.mock.calls.map(([line])=>line).join('\n'));
  } finally { stderr.mockRestore(); }
});
