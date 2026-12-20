import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { DiffCardView, type DiffReviewState } from './DiffCard';
import {
  DIFF_CARD_FILE_LINE_LIMIT, type DiffCardData, type DiffFile,
} from '../../lib/diff-card';
import zh from '../../locales/zh.json';
import en from '../../locales/en.json';

const makeT = (locale: unknown) => (key: string, options?: Record<string, unknown>) => {
  const value = key.split('.').reduce<unknown>(
    (node, part) => (node as Record<string, unknown>)?.[part], locale) as string;
  return typeof value === 'string'
    ? value.replace(/\{\{(\w+)\}\}/g, (_, name) => String(options?.[name] ?? ''))
    : key;
};
const t = makeT(zh);
const noop = () => undefined;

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
    ],
  }],
  truncated: false,
  ...overrides,
});

const card = (overrides: Partial<DiffCardData> = {}): DiffCardData => ({
  diffId: 'd1',
  repositoryLabel: 'ocean',
  baseRef: 'main',
  headRef: 'feat/x',
  files: [file()],
  totalAdditions: 2,
  totalDeletions: 1,
  truncated: false,
  ...overrides,
});

function render(overrides: {
  card?: DiffCardData;
  expandedPaths?: ReadonlySet<string>;
  visibleLinesByPath?: Readonly<Record<string, number>>;
  reviewState?: DiffReviewState;
  onReview?: (decision: 'approved' | 'rejected') => void;
  onRevert?: (path: string) => void;
  revertUnavailable?: boolean;
} = {}) {
  return renderToStaticMarkup(
    <DiffCardView
      card={overrides.card ?? card()}
      t={t}
      expandedPaths={overrides.expandedPaths ?? new Set()}
      visibleLinesByPath={overrides.visibleLinesByPath ?? {}}
      reviewState={overrides.reviewState ?? 'idle'}
      onToggleFile={noop}
      onLoadMore={noop}
      onReview={overrides.onReview}
      onRevert={overrides.onRevert}
      revertUnavailable={overrides.revertUnavailable}
    />);
}

describe('DiffCardView', () => {
  it('折叠态渲染文件行（path/+n/−n/status）且不渲染 hunk 内容', () => {
    const html = render();
    expect(html).toContain('ocean');
    expect(html).toContain('main → feat/x');
    expect(html).toContain('src/a.ts');
    expect(html).toContain('+2');
    expect(html).toContain('−1');
    expect(html).toContain('修改');
    expect(html).not.toContain('const b = 3;');
  });

  it('展开态经 DiffViewer 渲染 hunk 行', () => {
    const html = render({ expandedPaths: new Set(['src/a.ts']) });
    expect(html).toContain('const b = 3;');
    expect(html).toContain('const b = 2;');
  });

  it('有 diffId 时渲染批准/驳回并明示审阅记录语义', () => {
    const html = render({ onReview: noop });
    expect(html).toContain('批准');
    expect(html).toContain('驳回');
    expect(html).toContain('仅为审阅记录，不改变工具权限。');
  });

  it('无 CodeDiff id 时不渲染批准/驳回', () => {
    const html = render({
      card: card({ diffId: undefined }),
      onReview: noop,
    });
    expect(html).not.toContain('批准');
    expect(html).not.toContain('驳回');
  });

  it('无审阅通道（无 client）时不渲染批准/驳回', () => {
    const html = render();
    expect(html).not.toContain('批准');
  });

  it('已批准态显示记录结果', () => {
    const html = render({ onReview: noop, reviewState: 'approved' });
    expect(html).toContain('已批准');
    expect(html).toContain('审阅已记录。');
  });

  it('截断卡片明示已截断，超限文件只给统计行', () => {
    const html = render({
      card: card({
        truncated: true,
        files: [file({ hunks: [], truncated: true })],
      }),
      expandedPaths: new Set(['src/a.ts']),
    });
    expect(html).toContain('该 diff 已截断');
    expect(html).toContain('已截断');
    expect(html).toContain('src/a.ts');
    expect(html).not.toContain('const b = 3;');
  });

  it('二进制文件标注且无 hunk 内容', () => {
    const html = render({
      card: card({
        files: [file({
          path: 'logo.png', hunks: [], binary: true, additions: 0, deletions: 0,
        })],
        totalAdditions: 0,
        totalDeletions: 0,
      }),
    });
    expect(html).toContain('logo.png');
    expect(html).toContain('二进制');
  });

  it('单文件超过展开上限时显示继续加载与剩余行数', () => {
    const lines = Array.from(
      { length: DIFF_CARD_FILE_LINE_LIMIT + 30 },
      (_, index) => ({
        lineNumber: index + 1, type: 'addition' as const, content: `line-${index}`,
      }),
    );
    const html = render({
      card: card({ files: [file({ hunks: [{ header: '@@', lines }] })] }),
      expandedPaths: new Set(['src/a.ts']),
    });
    expect(html).toContain('继续加载（还剩 30 行）');
    expect(html).toContain(`line-${DIFF_CARD_FILE_LINE_LIMIT - 1}`);
    expect(html).not.toContain(`line-${DIFF_CARD_FILE_LINE_LIMIT}`);
  });

  it('onRevert 接线：传入才渲染退回按钮，云端只展示不可用说明', () => {
    expect(render()).not.toContain('退回');
    expect(render({ onRevert: noop })).toContain('退回');
    const cloud = render({ revertUnavailable: true });
    expect(cloud).toContain('云端会话无本地文件，无法退回');
    expect(cloud).not.toContain('>退回<');
    // A wired local revert wins over the unavailable note.
    expect(render({ onRevert: noop, revertUnavailable: true }))
      .not.toContain('云端会话无本地文件');
  });

  it('en/zh diff_card 与 rewind 文案键齐全对齐', () => {
    const keys = (locale: any) => Object.keys(locale.chat.diff_card).sort();
    expect(keys(en)).toEqual(keys(zh));
    expect(Object.keys((en as any).chat.rewind).sort())
      .toEqual(Object.keys((zh as any).chat.rewind).sort());
    expect(Object.keys((en as any).chat.diff_card.status).sort())
      .toEqual(Object.keys((zh as any).chat.diff_card.status).sort());
  });
});
