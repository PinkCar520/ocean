import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { LocalSidePanes } from './LocalSidePanes';
import { initialLocalRunState } from '../../lib/local-session';
import zh from '../../locales/zh.json';

const t = (key: string, options?: Record<string, string>) => {
  const value = key.split('.').reduce<unknown>(
    (node, part) => (node as Record<string, unknown>)?.[part], zh) as string;
  return Object.entries(options ?? {}).reduce(
    (text, [name, replacement]) => text.replace(`{{${name}}}`, replacement),
    value);
};

describe('LocalSidePanes', () => {
  it('renders only side panes and status, no composer or approval UI', () => {
    const html = renderToStaticMarkup(
      <LocalSidePanes
        state={{ ...initialLocalRunState, status: 'running',
          approvals: [{ approvalId: 'a1', toolName: 'bash', input: {} }] }}
        workspacePath="/tmp/repo"
        worktrees={[]}
        worktreeError={null}
        onRemoveWorktree={async () => true}
        t={t}
      />,
    );
    expect(html).toContain('本地会话');
    expect(html).toContain('改动');
    expect(html).not.toContain('计划');
    expect(html).toContain('data-local-side-panes');
    expect(html).not.toContain('max-h-64');
    expect(html).not.toContain('批准工具调用');
    expect(html).not.toContain('<textarea');
    // No resident worktree checkbox in the pane anymore.
    expect(html).not.toContain('type="checkbox"');
    expect(html).not.toContain('并行会话互不踩文件');
  });

  it('one cleanup entry: dirty commits first, clean removes directly', () => {
    const html = renderToStaticMarkup(
      <LocalSidePanes
        state={{ ...initialLocalRunState,
          worktree: { name: 'session-a', path: '/tmp/repo/.ocean/worktrees/session-a',
            branch: 'ocean/session-a', created: false } }}
        workspacePath="/tmp/repo"
        worktrees={[
          { name: 'session-a', path: '/tmp/repo/.ocean/worktrees/session-a',
            branch: 'ocean/session-a', dirty: true, missing: false },
          { name: 'session-b', path: '/tmp/repo/.ocean/worktrees/session-b',
            branch: 'ocean/session-b', dirty: false, missing: false },
          { name: 'session-c', path: '/tmp/repo/.ocean/worktrees/session-c',
            branch: 'ocean/session-c', dirty: false, missing: true },
        ]}
        worktreeError={null}
        currentWorktreeBranch="ocean/session-a"
        onRemoveWorktree={async () => true}
        t={t}
      />,
    );
    // Branch identifier wording matches the folder control tooltip.
    expect(html).toContain('worktree 分支');
    expect(html).toContain('ocean/session-a');
    expect(html).toContain('有未提交改动');
    // Manually deleted directory: labelled as such, plain cleanup.
    expect(html).toContain('目录已删除');
    expect(html).toContain('提交并清理');
    expect(html).toContain('>清理<');
    // Dirty entry is actionable now, not a disabled dead end.
    expect(html).not.toContain('disabled=""');
  });
});
