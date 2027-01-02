import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ChangesPane, highlightLineCached } from './ChangesPane';
import type { ChangesCardEntry } from '../../lib/changes-pane';
import type { GitChangesSnapshot } from '@ocean/contracts';
import zh from '../../locales/zh.json';
import en from '../../locales/en.json';

const t = (key: string, options?: Record<string, unknown>) => {
  const value = key.split('.').reduce<unknown>(
    (node, part) => (node as Record<string, unknown>)?.[part], zh) as string;
  return Object.entries(options ?? {}).reduce(
    (text, [name, v]) => text.replace(`{{${name}}}`, String(v)), value ?? key);
};

const entries: ChangesCardEntry[] = [{
  id: 't1', checkpointId: 'cp1',
  card: {
    files: [{
      path: '/repo/src/new.ts', status: 'added', additions: 1, deletions: 0,
      truncated: false,
      hunks: [{
        header: '@@ -0,0 +1 @@',
        lines: [{ lineNumber: 1, newLineNumber: 1, type: 'addition', content: 'export const x = 1;' }],
      }],
    }],
    totalAdditions: 1, totalDeletions: 0, truncated: false,
  },
}];

const workingTree: GitChangesSnapshot = {
  git: true, branch: 'feature', defaultBranch: 'main',
  scope: 'working-tree', totalFiles: 3, truncated: false,
  fetchedAt: 1700000000000,
  files: [
    {
      path: 'src/a.ts', status: 'modified', additions: 2, deletions: 1,
      truncated: false, group: 'staged', kind: 'file',
      hunks: [{
        header: '@@ -1 +1,2 @@',
        lines: [
          { lineNumber: 1, oldLineNumber: 1, type: 'deletion', content: 'old' },
          { lineNumber: 1, newLineNumber: 1, type: 'addition', content: 'new' },
          { lineNumber: 2, newLineNumber: 2, type: 'addition', content: 'more' },
        ],
      }],
    },
    {
      path: 'src/b.ts', status: 'modified', additions: 1, deletions: 0,
      truncated: false, group: 'unstaged', kind: 'file',
      hunks: [{
        header: '@@ -1 +1 @@',
        lines: [{ lineNumber: 1, newLineNumber: 1, type: 'addition', content: 'shell edit' }],
      }],
    },
    {
      path: 'notes.md', status: 'added', additions: 1, deletions: 0,
      truncated: false, group: 'untracked', kind: 'file', sizeBytes: 12,
      hunks: [{
        header: '@@ -0,0 +1 @@',
        lines: [{ lineNumber: 1, newLineNumber: 1, type: 'addition', content: 'hi' }],
      }],
    },
  ],
};

const branchChanges: GitChangesSnapshot = {
  ...workingTree, scope: 'branch', totalFiles: 1,
  files: [{ ...workingTree.files[0], group: 'branch' }],
};

describe('ChangesPane', () => {
  it('defaults to Working tree with staged/unstaged/untracked groups and revert', () => {
    const html = renderToStaticMarkup(
      <ChangesPane entries={entries} workingTree={workingTree}
        branchChanges={branchChanges} workspacePath="/repo"
        onRefreshGit={() => undefined}
        onRevertGitFile={async () => undefined}
        onOpenFile={() => undefined}
        onOpenExternal={async () => undefined} t={t} />,
    );
    expect(html).toContain('Working tree（未提交）');
    expect(html).toContain('data-changes-group="staged"');
    expect(html).toContain('已暂存');
    expect(html).toContain('未暂存');
    expect(html).toContain('未跟踪');
    expect(html).toContain('shell edit');
    expect(html).toContain('data-changes-revert="src/a.ts"');
    expect(html).toContain('撤销此文件');
    expect(html).toContain('data-changes-add-comment');
  });

  it('no git snapshot does not pretend working tree is clean', () => {
    const html = renderToStaticMarkup(
      <ChangesPane entries={entries} workspacePath="/repo"
        rewindAvailable onRewind={() => undefined}
        onOpenFile={() => undefined} t={t} />,
    );
    expect(html).toContain('data-changes-scope');
    expect(html).not.toContain('<select');
    expect(html).toContain('Working tree（未提交）');
    expect(html).not.toContain('Working tree 干净');
    expect(html).toContain('改动数据暂时读不到');
  });

  it('empty working tree shows clean state, scope menu stays', () => {
    const html = renderToStaticMarkup(
      <ChangesPane entries={[]}
        workingTree={{ ...workingTree, files: [], totalFiles: 0 }}
        branchChanges={{ ...branchChanges, files: [], totalFiles: 0 }}
        t={t} />,
    );
    expect(html).toContain('Working tree 干净，没有未提交改动。');
    expect(html).toContain('data-changes-scope');
  });

  it('cloud shared checkout states working tree unavailable', () => {
    const html = renderToStaticMarkup(
      <ChangesPane entries={entries}
        workingTree={{
          ...workingTree, reason: 'shared-checkout', files: [],
          totalFiles: 0,
        }}
        branchChanges={branchChanges} t={t} />,
    );
    expect(html).toContain('分支（相对 main）');
    expect(html).toContain('src/a.ts');
  });

  it('card placeholder height is estimated from lines, not fixed 600px', () => {
    const html = renderToStaticMarkup(
      <ChangesPane entries={entries} workingTree={workingTree} t={t} />,
    );
    expect(html).not.toContain('600px');
    expect(html).toContain('contain-intrinsic-size:auto 112px');
  });

  it('line highlight is computed once per language and content', () => {
    let calls = 0;
    const highlighter = {
      getLoadedLanguages: () => ['typescript'],
      codeToHtml: (code: string) => {
        calls += 1;
        return `<pre><code><span>${code}</span>\n</code></pre>`;
      },
    };
    const line = 'export const perfCacheProbe = 1;';
    expect(highlightLineCached(highlighter, 'typescript', line))
      .toContain('perfCacheProbe');
    expect(highlightLineCached(highlighter, 'typescript', line))
      .toContain('perfCacheProbe');
    expect(calls).toBe(1);
  });

  it('chat.changes locale keys align zh/en and zh menu is localized', () => {
    expect(Object.keys(zh.chat.changes).sort())
      .toEqual(Object.keys(en.chat.changes).sort());
    for (const value of Object.values(zh.chat.changes)) {
      expect(value).not.toMatch(/^(Go to|Show|File list|Find|Collapse|Expand|Side by|Word|Hide|Reload)/);
    }
  });
});
