import { describe, expect, it } from 'vitest';
import {
  aggregateChangesFiles, changesTotals, diffCardEntriesFromMessages,
  fileMatchesQuery, hideWhitespaceOnlyLines, mergeChangesEntries,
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

describe('cloud diff cards and count口径', () => {
  const cloudCard = card([{
    path: 'src/cloud.ts', status: 'modified', additions: 4, deletions: 1,
    truncated: false, hunks: [],
  }]);
  const messages = [
    { id: 'm1', parts: [{ type: 'text', text: 'hi' }] },
    {
      id: 'm2',
      parts: [
        {
          type: 'tool-invocation', toolCallId: 'c1',
          toolName: 'code.diff', output: cloudCard,
        },
        {
          type: 'dynamic-tool', toolCallId: 'c2',
          toolName: 'write_file',
          output: { ok: true, diff: card([{
            path: 'src/cloud.ts', status: 'modified',
            additions: 2, deletions: 0, truncated: false, hunks: [],
          }]) },
        },
        {
          type: 'tool-invocation', toolCallId: 'c3',
          toolName: 'read_file', output: { content: 'x' },
        },
      ],
    },
  ];

  it('extracts diff cards from cloud message parts', () => {
    const extracted = diffCardEntriesFromMessages(messages);
    expect(extracted.map((entry) => entry.id)).toEqual(['c1', 'c2']);
    expect(extracted[0].card.files[0].path).toBe('src/cloud.ts');
  });

  it('dedupes repeated tool call ids, first wins', () => {
    const extracted = diffCardEntriesFromMessages([
      ...messages,
      {
        id: 'm3',
        parts: [{
          type: 'tool-invocation', toolCallId: 'c1',
          toolName: 'code.diff', output: cloudCard,
        }],
      },
    ]);
    expect(extracted).toHaveLength(2);
  });

  it('merges local cards by id, overlaying the checkpoint', () => {
    const merged = mergeChangesEntries(
      diffCardEntriesFromMessages(messages),
      [
        { id: 'c2', card: cloudCard, checkpointId: 'cp-c2' },
        { id: 'local-only', card: cloudCard, checkpointId: 'cp-l' },
      ],
    );
    expect(merged.map((entry) => entry.id))
      .toEqual(['c1', 'c2', 'local-only']);
    expect(merged[1].checkpointId).toBe('cp-c2');
  });

  it('counts distinct files, sums lines across every card', () => {
    // Same file in two cards: one file, additions 4 + 2.
    expect(changesTotals(diffCardEntriesFromMessages(messages)))
      .toEqual({ count: 1, additions: 6, deletions: 1 });
    expect(changesTotals([]))
      .toEqual({ count: 0, additions: 0, deletions: 0 });
    // Matches the pane aggregation for the local fixture.
    const files = aggregateChangesFiles(entries, 'all');
    expect(changesTotals(entries)).toEqual({
      count: files.length,
      additions: files.reduce((sum, file) => sum + file.additions, 0),
      deletions: files.reduce((sum, file) => sum + file.deletions, 0),
    });
  });
});

import {
  anchorsForPath, commentAnchorKey, commentsForPath,
  estimateChangesCardHeight,
  gitSnapshotFiles, gitSnapshotTotals, indexChangesComments,
  loadChangesComments, saveChangesComments, stabilizeChangesFiles,
  stabilizeCommentIndex,
} from './changes-pane';
import type { GitChangesSnapshot } from '@ocean/contracts';

describe('git snapshot + comment persistence', () => {
  const snapshot: GitChangesSnapshot = {
    git: true, branch: 'feature', defaultBranch: 'main',
    scope: 'working-tree', totalFiles: 2, truncated: false, fetchedAt: 1,
    files: [
      {
        path: 'a.ts', status: 'modified', additions: 1, deletions: 0,
        hunks: [], truncated: false, group: 'staged', kind: 'file',
      },
      {
        path: 'a.ts', status: 'modified', additions: 2, deletions: 1,
        hunks: [], truncated: false, group: 'unstaged', kind: 'file',
      },
    ],
  };

  it('groups keep separate rows, totals dedupe paths', () => {
    expect(gitSnapshotFiles(snapshot).map((f) => f.key))
      .toEqual(['staged:a.ts', 'unstaged:a.ts']);
    expect(gitSnapshotTotals(snapshot))
      .toEqual({ count: 1, additions: 3, deletions: 1 });
    expect(gitSnapshotTotals({ ...snapshot, reason: 'shared-checkout' }))
      .toBeNull();
  });

  it('comments and draft survive a storage round trip', () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => { store.set(key, value); },
    };
    const comment = {
      id: 'c1', path: 'a.ts', oldLine: null, newLine: 3,
      lineContent: 'x', text: '看看这里', createdAt: 1,
    };
    saveChangesComments(storage, 's1', {
      comments: [comment], draft: { key: 'k', text: '草稿' },
    });
    expect(loadChangesComments(storage, 's1')).toEqual({
      comments: [comment], draft: { key: 'k', text: '草稿' },
    });
    expect(loadChangesComments(storage, 'other'))
      .toEqual({ comments: [], draft: null });
    expect(commentAnchorKey(comment)).toBe('a.ts||3|x');
  });
});

describe('changes pane performance helpers', () => {
  const file = (path: string, additions: number) => ({
    key: path, path, status: 'modified' as const, additions,
    deletions: 0, binary: false, truncated: false, occurrences: 1,
    file: {
      path, status: 'modified' as const, additions, deletions: 0,
      truncated: false, hunks: [],
    },
  });

  it('unchanged poll snapshot keeps file and array identity', () => {
    const first = [file('a.ts', 1), file('b.ts', 2)];
    const repolled = [file('a.ts', 1), file('b.ts', 2)];
    expect(stabilizeChangesFiles(first, repolled)).toBe(first);
  });

  it('only the changed file gets a new identity', () => {
    const first = [file('a.ts', 1), file('b.ts', 2)];
    const next = stabilizeChangesFiles(
      first, [file('a.ts', 1), file('b.ts', 3)]);
    expect(next).not.toBe(first);
    expect(next[0]).toBe(first[0]);
    expect(next[1]).not.toBe(first[1]);
    expect(next[1].additions).toBe(3);
  });

  it('comments index by anchor and path, empty path is stable', () => {
    const comment = {
      id: 'c1', path: 'a.ts', oldLine: null, newLine: 3,
      lineContent: 'x', text: 'hi', createdAt: 1,
    };
    const index = indexChangesComments([comment]);
    expect(anchorsForPath(index, 'a.ts').get('a.ts||3|x'))
      .toEqual([comment]);
    expect(commentsForPath(index.byPath, 'a.ts')).toEqual([comment]);
    expect(commentsForPath(index.byPath, 'none.ts'))
      .toBe(commentsForPath(index.byPath, 'other.ts'));
  });

  it('comment change on one path keeps other paths identity', () => {
    const mk = (id: string, path: string) => ({
      id, path, oldLine: null, newLine: 1, lineContent: 'x',
      text: id, createdAt: 1,
    });
    const first = indexChangesComments([mk('c1', 'a.ts'), mk('c2', 'b.ts')]);
    const next = stabilizeCommentIndex(first, indexChangesComments(
      [mk('c1', 'a.ts'), mk('c2', 'b.ts'), mk('c3', 'b.ts')]));
    expect(next.byPath.get('a.ts')).toBe(first.byPath.get('a.ts'));
    expect(anchorsForPath(next, 'a.ts'))
      .toBe(anchorsForPath(first, 'a.ts'));
    expect(next.byPath.get('b.ts')).not.toBe(first.byPath.get('b.ts'));
    expect(next.byPath.get('b.ts')).toHaveLength(2);
  });

  it('card placeholder height follows visible line count', () => {
    expect(estimateChangesCardHeight(
      { expanded: false, visibleLines: 100 })).toBe(37);
    expect(estimateChangesCardHeight(
      { expanded: true, visibleLines: 10 })).toBe(266);
    expect(estimateChangesCardHeight(
      { expanded: true, visibleLines: 500, hasLoadMore: true }))
      .toBe(37 + 9 + 500 * 22 + 44);
    expect(estimateChangesCardHeight(
      { expanded: true, visibleLines: 0, statsOnly: true })).toBe(72);
  });
});
