import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ChangesPane } from './ChangesPane';
import type { ChangesCardEntry } from '../../lib/changes-pane';
import zh from '../../locales/zh.json';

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

describe('ChangesPane', () => {
  it('renders scope range button, file list, A marker, dual numbers, viewed circle', () => {
    const html = renderToStaticMarkup(
      <ChangesPane entries={entries} workspacePath="/repo"
        rewindAvailable onRewind={() => undefined}
        onOpenFile={() => undefined} t={t} />,
    );
    expect(html).toContain('data-changes-pane');
    expect(html).toContain('data-changes-scope');
    expect(html).toContain('aria-haspopup="menu"');
    expect(html).not.toContain('<select');
    expect(html).toContain('本会话全部改动');
    expect(html).toContain('data-changes-file-list');
    expect(html).toContain('new.ts');
    expect(html).toContain('src');
    expect(html).toContain('+1');
    expect(html).toContain('data-diff-line="addition"');
    expect(html).toContain('export const x = 1;');
    expect(html).toContain('标记已查看');
    expect(html).toContain('Rewind 到此改动前');
    expect(html).toContain('在 Files 页签打开');
    expect(html).toContain('外部打开尚未接入');
  });

  it('empty state says working-tree compare is not wired', () => {
    const html = renderToStaticMarkup(
      <ChangesPane entries={[]} t={t} />,
    );
    expect(html).toContain('暂无改动');
    expect(html).toContain('working tree 实时对比尚未接入');
    expect(html).not.toContain('data-changes-scope');
  });
});

describe('ChangesPane git actions (integrate batch 4)', () => {
  it('offers stage/unstage/discard on a bound local workspace', () => {
    const html = renderToStaticMarkup(
      <ChangesPane entries={entries} workspacePath="/repo"
        onGitAction={async () => ({ status: 'M  src/new.ts' })}
        t={t} />,
    );
    expect(html).toContain('data-changes-git-action="stage"');
    expect(html).toContain('data-changes-git-action="unstage"');
    expect(html).toContain('data-changes-git-action="discard"');
    expect(html).toContain('暂存');
    expect(html).toContain('丢弃工作区改动');
  });

  it('states why git actions are unavailable on cloud', () => {
    const html = renderToStaticMarkup(
      <ChangesPane entries={entries}
        gitUnavailableReason="Git 操作需要绑定的本地 git 工作区；云端会话不能在此暂存或丢弃。"
        t={t} />,
    );
    expect(html).toContain('data-changes-git-action="stage"');
    expect(html).toContain('云端会话不能在此暂存或丢弃');
    expect(html).toMatch(/data-changes-git-action="stage"[^>]*disabled/);
  });
});
