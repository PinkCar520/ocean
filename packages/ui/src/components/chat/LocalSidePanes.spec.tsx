import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { LocalSidePanes } from './LocalSidePanes';
import { initialLocalRunState } from '../../lib/local-session';
import zh from '../../locales/zh.json';

const t = (key: string) => key.split('.').reduce<unknown>(
  (node, part) => (node as Record<string, unknown>)?.[part], zh) as string;

describe('LocalSidePanes', () => {
  it('renders only side panes and status, no composer or approval UI', () => {
    const html = renderToStaticMarkup(
      <LocalSidePanes
        state={{ ...initialLocalRunState, status: 'running',
          approvals: [{ approvalId: 'a1', toolName: 'bash', input: {} }] }}
        workspacePath="/tmp/repo"
        worktree={false}
        onWorktreeChange={() => undefined}
        worktrees={[]}
        worktreeError={null}
        onRemoveWorktree={() => undefined}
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
  });
});
