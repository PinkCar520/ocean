import { it, expect, vi } from 'vitest';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { announceDiagnostics } from './diagnosticPaths.js';
import { diagnosticFileUri, openDiagnosticFile } from './diagnosticFileLink.js';
import open from 'open';
import { stat } from 'node:fs/promises';

vi.mock('open', () => ({default: vi.fn(async () => ({}))}));
vi.mock('node:fs/promises', () => ({stat: vi.fn(async () => ({isFile: () => true}))}));

it('encodes local filenames without allowing injected terminal controls or arbitrary URLs', () => {
  const path = resolve('private dir', 'log #1.jsonl');
  expect(diagnosticFileUri(path)).toBe(pathToFileURL(path).href);
  expect(diagnosticFileUri(path)).toContain('%23');
  expect(diagnosticFileUri('https://example.com')).toBeUndefined();
  expect(diagnosticFileUri('relative.jsonl')).toBeUndefined();
  expect(diagnosticFileUri(path + '\x1b')).toBeUndefined();
});

it('opens only registered local diagnostics on explicit command, retaining the sensitive warning', async () => {
  const debug = resolve('private dir', 'debug.jsonl');
  const sensitive = resolve('private dir', 'content.jsonl');
  const stderr = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    announceDiagnostics('metadata', debug);
    announceDiagnostics('sensitive', sensitive);
    expect(await openDiagnosticFile('https://example.com')).toContain('Usage:');
    expect(open).not.toHaveBeenCalled();
    expect(await openDiagnosticFile('debug')).toContain('Requested opening');
    expect(open).toHaveBeenCalledWith(debug, {wait: false});
    expect(await openDiagnosticFile('sensitive')).toContain('Never share without review.');
    expect(open).toHaveBeenCalledWith(sensitive, {wait: false});
    vi.mocked(stat).mockRejectedValueOnce(new Error('missing'));
    expect(await openDiagnosticFile('debug')).toContain('Unable to open');
    expect(open).toHaveBeenCalledTimes(2);
  } finally { stderr.mockRestore(); }
});
