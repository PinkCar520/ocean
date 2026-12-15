import { expect, it } from 'vitest';
import { specializedToolResult, type DisplayToolCall } from './ToolCallDisplay.js';
const call = (name: string, args: unknown = {}): DisplayToolCall => ({ id: 'one', name, args });
it('bounds actual shell output and distinguishes stderr from exit failure', () => {
  const lines = specializedToolResult(call('bash'), { data: { exitCode: 0, stdout: 'a\nb\nc\nd\ne\nf\n', stderr: 'warning\x1b[31m' } })!;
  expect(lines[0]).toEqual({ text: 'Exit code 0', tone: 'muted' });
  expect(lines.map(line => line.text)).toContain('… +1 lines');
  expect(lines.map(line => line.text)).toContain('Stderr:');
  expect(lines.at(-1)?.tone).toBe('warning');
  expect(lines.at(-1)?.text).not.toContain('\x1b');
  expect(specializedToolResult(call('powershell'), { data: { exitCode: 2, stderr: 'failed' } })?.[0]).toEqual({ text: 'Exit code 2', tone: 'danger' });
  expect(specializedToolResult(call('bash'), { data: null, error: 'denied' })).toBeUndefined();
});
it('renders confirmed writes and replacements without checkpoint IDs or fabricated diff counts', () => {
  expect(specializedToolResult(call('file_write', { content: 'a\n中文\n' }), { data: { path: 'a.ts', bytesWritten: 5, checkpointId: 'PRIVATE' }, ui: { props: { content: 'a\n中文\n' } } })).toEqual([{ text: 'Wrote 2 lines' }]);
  const edit = call('file_edit', { old_string: 'old', new_string: 'new' });
  expect(specializedToolResult(edit, { data: { replaced: true, checkpointId: 'PRIVATE' } })).toEqual([{ text: 'Replaced matching text' }, { text: '- old', tone: 'danger' }, { text: '+ new', tone: 'success' }]);
  expect(specializedToolResult(edit, { error: 'denied', data: { replaced: true } })).toBeUndefined();
  expect(specializedToolResult(call('file_patch'), { data: { appliedEdits: 1 }, ui: { props: { diff: [{type:'deletion',content:'old'},{type:'addition',content:'new'}] } } })).toMatchObject([{text:'Applied 1 edit'},{text:'- old'},{text:'+ new'}]);
});
it('preserves search mode and truncation evidence', () => {
  expect(specializedToolResult(call('grep'), { data: { mode:'files_with_matches', matches:['a','b'], truncated:true } })).toEqual([{text:'Found 2+ files'}]);
  expect(specializedToolResult(call('grep'), { data: { mode:'content', matches:['a:1:match'] } })).toEqual([{text:'Found 1 matching line'}]);
  expect(specializedToolResult(call('glob'), { data: { files:['a'] } })).toEqual([{text:'Found 1 file'}]);
});
