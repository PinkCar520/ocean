import React from 'react';
import { renderToString } from 'ink';
import { it, expect, vi } from 'vitest';
import { announceDiagnostics } from '../../observability/diagnosticPaths.js';
import { diagnosticCommand } from '../../observability/debugLog.js';
import { DiagnosticNotice } from './DiagnosticNotice.js';

it('mirrors both startup notices in the fixed frame and retains full paths on small screens', () => {
  const frame = (rows:number) => renderToString(<DiagnosticNotice rows={rows} columns={120}/>, {columns:120});
  expect(frame(24).trim()).toBe('');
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
    expect(diagnosticCommand('paths','test')).toBe(stderr.mock.calls.map(([line])=>line).join('\n'));
  } finally { stderr.mockRestore(); }
});
