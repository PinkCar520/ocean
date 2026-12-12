import React from 'react';
import { Box, Text, renderToString } from 'ink';
import { it, expect, vi } from 'vitest';
vi.mock('../../utils/supports-hyperlinks.js', () => ({supportsHyperlinks: () => false}));
import { announceDiagnostics } from '../../observability/diagnosticPaths.js';
import { diagnosticCommand } from '../../observability/debugLog.js';
import { DiagnosticHeader, DiagnosticNotice } from './DiagnosticNotice.js';

it('renders compact diagnostic status at the upper right and retains full paths in /debug paths', () => {
  const frame = (rows:number) => renderToString(<DiagnosticNotice rows={rows} columns={120} hyperlinks={false}/>, {columns:120});
  expect(frame(24).trim()).toBe('');
  const header = (columns: number, enabled = true) => renderToString(
    <DiagnosticHeader enabled={enabled} rows={32} columns={columns}>
      <Box paddingTop={1}><Text>Ocean Code</Text></Box>
    </DiagnosticHeader>, {columns},
  );
  expect(header(160)).not.toContain('Debug');
  const stderr = vi.spyOn(console, 'error').mockImplementation(()=>{});
  try {
    announceDiagnostics('metadata','/tmp/ocean-debug-EPQq81/debug.jsonl');
    expect(frame(24)).toContain('● Debug: debug.jsonl');
    expect(frame(24)).not.toContain('Sensitive');
    announceDiagnostics('sensitive','/tmp/ocean-sensitive-diagnostics-FKE4RA/content.jsonl');
    expect(stderr).toHaveBeenCalledTimes(2);
    expect(frame(24)).toContain('● Debug: debug.jsonl');
    expect(frame(24)).toContain('● Sensitive: content.jsonl');
    expect(frame(24)).not.toContain('/tmp/');
    const linked = renderToString(<DiagnosticNotice rows={24} columns={120} hyperlinks={true}/>, {columns:120});
    expect(linked).toContain('file:///tmp/ocean-debug-EPQq81/debug.jsonl');
    expect(linked).toContain('file:///tmp/ocean-sensitive-diagnostics-FKE4RA/content.jsonl');
    expect(linked).toContain('\x1b]8;;');
    expect(frame(24)).not.toContain('secrets');
    expect(frame(14)).toContain('● Sensitive: content.jsonl');
    const wide = header(160);
    const titleLine = wide.split('\n').find(line => line.includes('Ocean Code'))!;
    expect(titleLine).toContain('● Debug: debug.jsonl');
    expect(titleLine.indexOf('● Debug')).toBeGreaterThan(120);
    expect(wide.replace(/\x1b\]8;;[^\x07]*\x07/g, '').replace(/\x1b\[[0-9;]*m/g, '')).toContain('● Sensitive: content.jsonl');
    const sensitiveLine = wide.split('\n').find(line => line.includes('● Sensitive'))!;
    expect(sensitiveLine.indexOf('● Sensitive')).toBe(titleLine.indexOf('● Debug'));
    expect(wide).not.toContain('secrets');
    const narrow = header(80);
    expect(narrow).toContain('● Debug: debug.jsonl');
    expect(narrow).toContain('● Sensitive: content.jsonl');
    expect(narrow.indexOf('● Debug')).toBeLessThan(narrow.indexOf('Ocean Code'));
    const narrowLines = narrow.split('\n');
    expect(narrowLines.find(line => line.includes('● Debug'))!.indexOf('● Debug'))
      .toBe(narrowLines.find(line => line.includes('● Sensitive'))!.indexOf('● Sensitive'));
    const compact = renderToString(<DiagnosticNotice rows={24} columns={28} hyperlinks={false}/>, {columns:28});
    expect(compact).toContain('● Debug: debug.jsonl');
    expect(compact).toContain('● Sensitive: content.jsonl');
    expect(compact).not.toContain('ocean-debug-EPQq81');
    expect(header(160, false)).not.toContain('Debug');
    expect(diagnosticCommand('paths','test')).toBe(stderr.mock.calls.map(([line])=>line).join('\n'));
    expect(diagnosticCommand('paths','test')).toContain('Never share without review.');
    announceDiagnostics('metadata');
    announceDiagnostics('sensitive');
    expect(frame(24)).toContain('○ Debug: unavailable');
    expect(frame(24)).toContain('○ Sensitive: unavailable');
    expect(diagnosticCommand('paths','test')).toContain('CONTENT_CAPTURE_UNAVAILABLE');
  } finally { stderr.mockRestore(); }
});
