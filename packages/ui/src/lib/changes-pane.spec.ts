import { describe, expect, it } from 'vitest';
import {
  aggregateChangesFiles, fileMatchesQuery, hideWhitespaceOnlyLines,
  numberDiffLines, sideBySideRows, workspaceRelativePath,
  type ChangesCardEntry,
} from './changes-pane';
import type { DiffCardData } from './diff-card';

const card = (files: DiffCardData['files']): DiffCardData => ({
  files,
  totalAdditions: files.reduce((sum, file) => sum + file.additions, 0),
  totalDeletions: files.reduce((sum, file) => sum + file.deletions, 0),
  truncated: false,
});

const entries: ChangesCardEntry[] = [
  {
    id: 't1', checkpointId: 'cp1',
    card: card([{
      path: '/repo/src/a.ts', status: 'modified', additions: 2, deletions: 1,
      truncated: false,
      hunks: [{
        header: '@@ -10,3 +10,4 @@',
        lines: [
          { lineNumber: 10, type: 'context', content: 'keep' },
          { lineNumber: 11, type: 'deletion', content: 'old  line' },
          { lineNumber: 11, type: 'addition', content: 'old line' },
          { lineNumber: 12, type: 'addition', content: 'brand new' },
        ],
      }],
    }]),
  },
  {
    id: 't2', checkpointId: 'cp2',
    card: card([
      {
        path: '/repo/src/a.ts', status: 'modified', additions: 1, deletions: 0,
        truncated: false,
        hunks: [{
          header: '',
          lines: [{
            lineNumber: 20, oldLineNumber: 19, newLineNumber: 20,
            type: 'addition', content: 'later',
          }],
        }],
      },
      {
        path: '/repo/new.md', status: 'added', additions: 3, deletions: 0,
        truncated: false, hunks: [],
      },
    ]),
  },
];

describe('changes pane logic', () => {
  it('aggregates all-session scope by path, latest card wins', () => {
    const files = aggregateChangesFiles(entries, 'all');
    expect(files).toHaveLength(2);
    const a = files.find((file) => file.path.endsWith('a.ts'))!;
    expect(a.additions).toBe(3);
    expect(a.deletions).toBe(1);
    expect(a.occurrences).toBe(2);
    expect(a.checkpointId).toBe('cp2');
    expect(a.file.hunks[0].lines[0].content).toBe('later');
  });

  it('single-card scope only lists that card', () => {
    const files = aggregateChangesFiles(entries, 't1');
    expect(files).toHaveLength(1);
    expect(files[0].occurrences).toBe(1);
  });

  it('derives dual line numbers from the hunk header', () => {
    const numbered = numberDiffLines(entries[0].card.files[0]);
    expect(numbered.map((line) => [line.oldLine, line.newLine])).toEqual([
      [10, 10], [11, null], [null, 11], [null, 12],
    ]);
  });

  it('prefers explicit dual line numbers from the producer', () => {
    const numbered = numberDiffLines(entries[1].card.files[0]);
    expect(numbered[0].oldLine).toBe(19);
    expect(numbered[0].newLine).toBe(20);
  });

  it('hide-whitespace drops whitespace-only pairs, keeps real changes', () => {
    const numbered = numberDiffLines(entries[0].card.files[0]);
    const kept = hideWhitespaceOnlyLines(numbered);
    expect(kept.map((line) => line.line.content)).toEqual(['keep', 'brand new']);
  });

  it('side-by-side pairs deletions with additions', () => {
    const rows = sideBySideRows(numberDiffLines(entries[0].card.files[0]));
    expect(rows.map((row) => [
      row.left?.line.content ?? null, row.right?.line.content ?? null,
    ])).toEqual([
      ['keep', 'keep'],
      ['old  line', 'old line'],
      [null, 'brand new'],
    ]);
  });

  it('find matches path and line content', () => {
    const files = aggregateChangesFiles(entries, 'all');
    expect(fileMatchesQuery(files[0], 'later')).toBe(true);
    expect(fileMatchesQuery(files[0], 'no-such-text')).toBe(false);
    expect(fileMatchesQuery(files[1], 'new.md')).toBe(true);
  });

  it('relativizes local paths, rejects outside-workspace paths', () => {
    expect(workspaceRelativePath('/repo/src/a.ts', '/repo')).toBe('src/a.ts');
    expect(workspaceRelativePath('/elsewhere/a.ts', '/repo')).toBeNull();
    expect(workspaceRelativePath('src/a.ts', undefined)).toBe('src/a.ts');
    expect(workspaceRelativePath('/repo/src/a.ts', undefined)).toBeNull();
  });
});
