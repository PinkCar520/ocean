import { describe, expect, it } from 'vitest';
import {
  canReviewDiff, diffCardFromToolResult, diffReviewPath, flattenDiffHunks,
  isDiffCardTruncated, isStatsOnlyFile, visibleDiffHunks,
  DIFF_CARD_FILE_LINE_LIMIT, type DiffCardData, type DiffFile,
} from './diff-card';

const file = (overrides: Partial<DiffFile> = {}): DiffFile => ({
  path: 'src/a.ts',
  status: 'modified',
  additions: 2,
  deletions: 1,
  hunks: [{
    header: '@@ -1,2 +1,3 @@',
    lines: [
      { lineNumber: 1, type: 'context', content: 'const a = 1;' },
      { lineNumber: 2, type: 'deletion', content: 'const b = 2;' },
      { lineNumber: 2, type: 'addition', content: 'const b = 3;' },
      { lineNumber: 3, type: 'addition', content: 'const c = 4;' },
    ],
  }],
  truncated: false,
  ...overrides,
});

const card = (overrides: Partial<DiffCardData> = {}): DiffCardData => ({
  diffId: 'd1',
  repositoryLabel: 'ocean',
  branch: 'main',
  baseRef: 'main',
  headRef: 'feat/x',
  files: [file(), file({ path: 'src/b.ts', status: 'added', additions: 5, deletions: 0 })],
  totalAdditions: 7,
  totalDeletions: 1,
  truncated: false,
  ...overrides,
});

describe('diffCardFromToolResult', () => {
  it('maps a code.diff result to card data with consistent totals', () => {
    const mapped = diffCardFromToolResult('code.diff', card());
    expect(mapped).not.toBeNull();
    expect(mapped!.files).toHaveLength(2);
    expect(mapped!.files.reduce((sum, entry) => sum + entry.additions, 0))
      .toBe(mapped!.totalAdditions);
    expect(mapped!.files.reduce((sum, entry) => sum + entry.deletions, 0))
      .toBe(mapped!.totalDeletions);
    expect(canReviewDiff(mapped!)).toBe(true);
  });

  it('maps a write-tool result diff field (NotebookEdit shape)', () => {
    const local = card({ diffId: undefined, repositoryLabel: undefined });
    const mapped = diffCardFromToolResult('NotebookEdit', {
      checkpointId: 'c1', path: 'n.ipynb', diff: local,
    });
    expect(mapped?.files[0].path).toBe('src/a.ts');
    expect(canReviewDiff(mapped!)).toBe(false);
  });

  it('accepts prefixed/underscored tool names from the stream', () => {
    expect(diffCardFromToolResult('tool-code_diff', card())?.diffId).toBe('d1');
  });

  it('accepts a JSON-stringified result', () => {
    expect(diffCardFromToolResult('code.diff', JSON.stringify(card()))?.diffId)
      .toBe('d1');
  });

  it('returns null for non-diff results and malformed cards', () => {
    expect(diffCardFromToolResult('web.get', { content: 'x' })).toBeNull();
    expect(diffCardFromToolResult('code.diff', { error: 'BRANCH_NOT_FOUND' }))
      .toBeNull();
    expect(diffCardFromToolResult('NotebookEdit', { diff: { files: 'no' } }))
      .toBeNull();
    expect(diffCardFromToolResult('code.diff', null)).toBeNull();
  });
});

describe('truncation判定', () => {
  it('超限文件 truncated 且只给统计行', () => {
    const truncatedFile = file({ hunks: [], truncated: true });
    expect(isStatsOnlyFile(truncatedFile)).toBe(true);
    expect(isDiffCardTruncated(card({ files: [truncatedFile] }))).toBe(true);
    expect(isDiffCardTruncated(card({ truncated: true }))).toBe(true);
    expect(isDiffCardTruncated(card())).toBe(false);
  });

  it('二进制文件无 hunks 且只给统计行', () => {
    const binary = file({ path: 'logo.png', hunks: [], binary: true, additions: 0, deletions: 0 });
    expect(binary.hunks).toEqual([]);
    expect(isStatsOnlyFile(binary)).toBe(true);
  });

  it('单文件展开上限截取行数并报告剩余', () => {
    const lines = Array.from({ length: DIFF_CARD_FILE_LINE_LIMIT + 120 }, (_, index) => ({
      lineNumber: index + 1, type: 'addition' as const, content: `line ${index}`,
    }));
    const big = file({ hunks: [{ header: '@@', lines }] });
    const first = visibleDiffHunks(big, DIFF_CARD_FILE_LINE_LIMIT);
    expect(first.hunks[0].lines).toHaveLength(DIFF_CARD_FILE_LINE_LIMIT);
    expect(first.remaining).toBe(120);
    const all = visibleDiffHunks(big, DIFF_CARD_FILE_LINE_LIMIT * 2);
    expect(all.remaining).toBe(0);
    expect(all.hunks[0].lines).toHaveLength(lines.length);
  });

  it('跨 hunk 累计上限', () => {
    const hunk = (count: number) => ({
      header: '@@',
      lines: Array.from({ length: count }, (_, index) => ({
        lineNumber: index + 1, type: 'context' as const, content: 'x',
      })),
    });
    const multi = file({ hunks: [hunk(300), hunk(300)] });
    const visible = visibleDiffHunks(multi, DIFF_CARD_FILE_LINE_LIMIT);
    expect(visible.hunks).toHaveLength(2);
    expect(visible.hunks[1].lines).toHaveLength(200);
    expect(visible.remaining).toBe(100);
  });
});

describe('helpers', () => {
  it('flattenDiffHunks 保留 hunk 头为上下文行', () => {
    const lines = flattenDiffHunks(file().hunks);
    expect(lines[0]).toEqual({ lineNumber: 0, type: 'context', content: '@@ -1,2 +1,3 @@' });
    expect(lines).toHaveLength(5);
  });

  it('diffReviewPath 指向既有 review 接口并转义 id', () => {
    expect(diffReviewPath('d 1')).toBe('/api/code/diffs/d%201/reviews');
  });
});
