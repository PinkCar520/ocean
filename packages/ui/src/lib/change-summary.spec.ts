import { describe, expect, it } from 'vitest';
import { summarizeTurnChanges } from './change-summary';

const editPart = (toolCallId: string, files: Array<{ path: string; additions: number; deletions: number }>) => ({
  type: 'tool-invocation',
  toolCallId,
  toolName: 'file_edit',
  state: 'output-available',
  input: { path: files[0]?.path },
  output: {
    ok: true,
    diff: {
      files: files.map(file => ({ ...file, status: 'modified', hunks: [], truncated: false })),
      totalAdditions: files.reduce((sum, file) => sum + file.additions, 0),
      totalDeletions: files.reduce((sum, file) => sum + file.deletions, 0),
      truncated: false,
    },
  },
});

describe('summarizeTurnChanges', () => {
  it('lists one row per file and sums the deltas of a file touched twice', () => {
    const summary = summarizeTurnChanges([
      editPart('c1', [{ path: 'src/a.ts', additions: 2, deletions: 1 }]),
      editPart('c2', [
        { path: 'src/a.ts', additions: 1, deletions: 3 },
        { path: 'src/b.ts', additions: 4, deletions: 0 },
      ]),
    ]);
    expect(summary.files).toEqual([
      { path: 'src/a.ts', additions: 3, deletions: 4 },
      { path: 'src/b.ts', additions: 4, deletions: 0 },
    ]);
    expect(summary.totalAdditions).toBe(7);
    expect(summary.totalDeletions).toBe(4);
  });

  it('ignores calls with no change card', () => {
    const summary = summarizeTurnChanges([
      { type: 'tool-invocation', toolName: 'bash', state: 'output-available', input: { command: 'ls' }, output: { ok: true, output: 'a.ts' } },
      { type: 'text', text: 'done' },
    ]);
    expect(summary.files).toEqual([]);
    expect(summary.totalAdditions).toBe(0);
  });
});
