import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { WorkspaceTabs } from './WorkspaceTabs';
import { ActivityPanel } from './ActivityPanel';
import zh from '../../locales/zh.json';

const t = (key: string, options?: Record<string, unknown>) => {
  const value = key.split('.').reduce<unknown>(
    (node, part) => (node as Record<string, unknown>)?.[part], zh) as string;
  return Object.entries(options ?? {}).reduce(
    (text, [name, replacement]) => text.replace(`{{${name}}}`, String(replacement)),
    value);
};

describe('WorkspaceTabs entry list', () => {
  it('shows the six entries in order with shortcuts and changes count', () => {
    const html = renderToStaticMarkup(
      <WorkspaceTabs changesCount={3} changesAdditions={17} changesDeletions={2} renderContent={() => null} t={t} />,
    );
    const order = ['changes', 'browser', 'files', 'terminal', 'side-chat', 'ios-simulator']
      .map((kind) => html.indexOf(`data-workspace-entry="${kind}"`));
    expect(order.every((index) => index >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    for (const shortcut of ['⇧⌘D', '⇧⌘B', '⇧⌘F', '⌘J', '⌘;']) {
      expect(html).toContain(shortcut);
    }
    expect(html).toContain('data-changes-count');
    expect(html).toContain('+17');
    expect(html).toContain('−2');
    // The entry list is centered; fullscreen is owned by the session header.
    expect(html).toContain('justify-center');
    expect(html).not.toContain('data-workspace-fullscreen-button');
  });

  it('left-edge resize handle with width bounds, default 600', () => {
    const html = renderToStaticMarkup(
      <WorkspaceTabs renderContent={() => null} t={t} />,
    );
    expect(html).toContain('data-workspace-resize-handle');
    expect(html).toContain('cursor-col-resize');
    expect(html).toContain('调整右侧栏宽度');
    expect(html).toContain('data-workspace-width="600"');
    expect(html).toContain('aria-valuemin="420"');
    expect(html).toContain('aria-valuemax="900"');
    expect(html).toContain('width:600px');
    // 9px hot zone with a 2px visible line.
    expect(html).toContain('w-[9px]');
    expect(html).toContain('w-[2px]');
  });

  it('tab bar interactive zones carve out of the titlebar drag strip', () => {
    // Regression (draft new session, Files tab open): with no
    // conversation header the tab bar is the window's top row and
    // the fixed titlebar drag strip (Sidebar, navigation layer
    // z-200, h-14) covers it, swallowing tab/close/+ clicks. The
    // tablist, "+" zone and resize handle must be no-drag and
    // stack above that strip; the reserved toggle slot (pr-14)
    // stays outside those zones.
    const source = readFileSync(
      new URL('./WorkspaceTabs.tsx', import.meta.url), 'utf8');
    const zones = source.match(/titlebar-no-drag[^"]*z-\[201\]/g) ?? [];
    expect(zones.length).toBeGreaterThanOrEqual(3);
    expect(source).toContain('role="tablist"');
    expect(source).toMatch(
      /role="tablist"[\s\S]{0,200}titlebar-no-drag pointer-events-auto relative z-\[201\]/);
    expect(source).toContain('pr-14');
  });

  it('hides the changes count when there are no changes', () => {
    const html = renderToStaticMarkup(
      <WorkspaceTabs changesCount={0} renderContent={() => null} t={t} />,
    );
    expect(html).not.toContain('data-changes-count');
  });

});

describe('ActivityPanel', () => {
  const baseProps = {
    open: true,
    onOpenChange: () => undefined,
    environmentLabel: '本地',
    workspacePath: '/tmp/repo',
    branch: 'main',
    changesCount: 2,
    onOpenTab: () => undefined,
    t,
  };

  it('starts with Environment, has no title row and no close button', () => {
    const html = renderToStaticMarkup(<ActivityPanel {...baseProps} t={t} />);
    expect(html).toContain('data-activity-panel');
    expect(html.indexOf('环境')).toBeLessThan(html.indexOf('/tmp/repo'));
    expect(html).toContain('main');
    expect(html).toContain('repo · main');
    // Create PR is visibly unavailable without a real path.
    expect(html).toContain('data-activity-create-pr');
    expect(html).toContain('disabled=""');
    // No-data sections are hidden, not placeholder rows.
    expect(html).not.toContain('连接器');
    expect(html).not.toContain('来源文件');
    expect(html).not.toContain('上下文占用');
    expect(html).not.toContain('Worktree 清理');
    expect(html).not.toContain('>警告<');
  });

  it('shows connectors, sources, context and warnings when data exists', () => {
    const html = renderToStaticMarkup(
      <ActivityPanel
        {...baseProps}
        connectors={[{ id: 'gh', name: 'GitHub', status: 'online', enabled: true }]}
        sources={[{ name: 'src/index.ts', kind: 'tool' }]}
        contextUsage={{
          context: { promptTokens: 10, estimatedTokens: 500, contextWindow: 1000 },
          totals: {
            inputTokens: 0, outputTokens: 0, cacheReadTokens: 0,
            cacheTrackedInputTokens: 0, unknownCalls: 0, measuredCalls: 0,
          },
        }}
        sandboxWarnings={['FOO 已透传']}
        t={t}
      />,
    );
    expect(html).toContain('连接器');
    expect(html).toContain('连接器');
    expect(html).toContain('0 to reconnect');
    expect(html).toContain('来源文件');
    expect(html).toContain('src/index.ts');
    expect(html).toContain('已用 50%');
    expect(html).toContain('data-sandbox-env-warning');
    expect(html).toContain('FOO 已透传');
  });

  it('lists side chats with delete affordance and an empty state', () => {
    const html = renderToStaticMarkup(
      <ActivityPanel
        {...baseProps}
        sideChats={[{ id: 'side-1', title: '第一个问题' }]}
        onOpenSideChat={() => undefined}
        onNewSideChat={() => undefined}
        onDeleteSideChat={() => undefined}
        t={t}
      />,
    );
    expect(html).toContain('data-activity-side-chat-item="side-1"');
    expect(html).toContain('第一个问题');
    expect(html).toContain('data-activity-side-chat-delete="side-1"');
    expect(html).toContain('新建侧边聊天');
    const empty = renderToStaticMarkup(
      <ActivityPanel {...baseProps} sideChats={[]} t={t} />,
    );
    expect(empty).toContain('data-activity-side-chats-empty');
    expect(empty).toContain('还没有侧边聊天');
  });

  it('renders only the trigger when closed', () => {
    const html = renderToStaticMarkup(
      <ActivityPanel {...baseProps} open={false} t={t} />,
    );
    expect(html).toContain('data-activity-panel-trigger');
    expect(html).not.toContain('data-activity-panel=""');
    expect(html).not.toContain('环境');
  });
});

describe('ActivityPanel batch-A honesty', () => {
  const baseProps = {
    open: true,
    onOpenChange: () => undefined,
    environmentLabel: '本地',
    workspacePath: '/tmp/repo',
    branch: 'main',
    changesCount: 2,
    changesAdditions: 5,
    changesDeletions: 1,
    onOpenTab: () => undefined,
    t,
  };

  it('has no save-environment control', () => {
    const html = renderToStaticMarkup(<ActivityPanel {...baseProps} t={t} />);
    expect(html).not.toContain('data-activity-save-environment');
    expect(html).not.toContain('Saved');
  });

  it('states the branch is bound instead of a dead click', () => {
    const html = renderToStaticMarkup(<ActivityPanel {...baseProps} t={t} />);
    expect(html).toContain('data-activity-branch-locked');
    expect(html).toContain('分支已随会话绑定');
    expect(html).not.toContain('<button type="button" data-activity-branch');
  });

  it('shows the changes empty state and stated scope at zero', () => {
    const html = renderToStaticMarkup(
      <ActivityPanel {...baseProps} changesCount={0}
        changesAdditions={0} changesDeletions={0} t={t} />,
    );
    expect(html).toContain('本会话暂无改动');
    expect(html).toContain('data-activity-changes-scope');
    expect(html).toContain('不含 working tree 实时对比');
    expect(html).not.toContain('+0');
  });
});

describe('WorkspaceTabs draft entry set (§5.2)', () => {
  const entriesOf = (html: string) => [
    ...html.matchAll(/data-workspace-entry="([^"]+)"/g),
  ].map((match) => match[1]);

  it('bound local draft lists workspace tools, iOS only when detected', () => {
    const plain = renderToStaticMarkup(
      <WorkspaceTabs availableKinds={['browser', 'files', 'terminal']}
        renderContent={() => null} t={t} />,
    );
    expect(entriesOf(plain)).toEqual(['browser', 'files', 'terminal']);
    expect(plain).not.toContain('⇧⌘D');
    expect(plain).not.toContain('⌘;');
    const ios = renderToStaticMarkup(
      <WorkspaceTabs
        availableKinds={['browser', 'files', 'terminal', 'ios-simulator']}
        renderContent={() => null} t={t} />,
    );
    expect(entriesOf(ios))
      .toEqual(['browser', 'files', 'terminal', 'ios-simulator']);
  });

  it('bound cloud draft lists Files + Browser, Terminal absent not disabled', () => {
    const html = renderToStaticMarkup(
      <WorkspaceTabs availableKinds={['browser', 'files']}
        renderContent={() => null} t={t} />,
    );
    expect(entriesOf(html)).toEqual(['browser', 'files']);
    expect(html).not.toContain('终端');
    expect(html).not.toContain('iOS 模拟器');
    expect(html).not.toContain('⌘J');
  });

  it('unbound draft shows only the localized guidance, no entry group', () => {
    const html = renderToStaticMarkup(
      <WorkspaceTabs availableKinds={[]}
        emptyGuide="先选择文件夹，选定后这里会出现文件、终端与浏览器等工作区工具。"
        renderContent={() => null} t={t} />,
    );
    expect(entriesOf(html)).toEqual([]);
    expect(html).toContain('data-workspace-entry-guide');
    expect(html).toContain('先选择文件夹');
    expect(html).not.toContain('data-workspace-entry-list');
  });

  it('started conversation completes Changes and Side chat', () => {
    const html = renderToStaticMarkup(
      <WorkspaceTabs changesCount={1}
        availableKinds={[
          'changes', 'browser', 'files', 'terminal', 'side-chat',
          'ios-simulator',
        ]}
        renderContent={() => null} t={t} />,
    );
    expect(entriesOf(html)).toEqual([
      'changes', 'browser', 'files', 'terminal', 'side-chat',
      'ios-simulator',
    ]);
    expect(html).toContain('⇧⌘D');
    expect(html).toContain('⌘;');
  });
});

describe('WorkspaceTabs fullscreen and file tabs', () => {
  it('keeps the fullscreen control outside the workspace content', () => {
    const html = renderToStaticMarkup(
      <WorkspaceTabs renderContent={() => null} t={t} />,
    );
    expect(html).not.toContain('data-workspace-fullscreen-button');
  });
});

describe('right-sidebar boundary (integrate batch 4)', () => {
  it('cloud environment shows repository, branch and model like local', () => {
    const html = renderToStaticMarkup(
      <ActivityPanel open onOpenChange={() => undefined}
        environmentLabel="云端" workspaceLabel="owner/repo"
        branch="dev" modelLabel="自动 · 按峰谷时段自动路由"
        changesCount={0} onOpenTab={() => undefined} t={t} />,
    );
    expect(html).toContain('owner/repo');
    expect(html).toContain('dev');
    expect(html).toContain('自动 · 按峰谷时段自动路由');
    const unbound = renderToStaticMarkup(
      <ActivityPanel open onOpenChange={() => undefined}
        environmentLabel="云端" workspaceLabel="未绑定仓库" workspaceUnbound
        branch="无分支" modelLabel="未选择模型"
        changesCount={0} onOpenTab={() => undefined} t={t} />,
    );
    expect(unbound).toContain('data-activity-folder-unbound');
    expect(unbound).toContain('未绑定仓库');
    expect(unbound).toContain('无分支');
  });

  it('source rows relativize, and state attachment/outside kinds', () => {
    const html = renderToStaticMarkup(
      <ActivityPanel open onOpenChange={() => undefined}
        environmentLabel="本地" workspacePath="/tmp/repo" branch="main"
        changesCount={0} onOpenTab={() => undefined}
        sources={[
          { name: '/tmp/repo/src/index.ts', kind: 'tool' },
          { name: 'notes.txt', kind: 'attachment' },
          { name: '/etc/passwd', kind: 'tool' },
        ]}
        t={t} />,
    );
    expect(html).toContain('data-activity-source-kind="file"');
    expect(html).toContain('src/index.ts');
    expect(html).not.toContain('/tmp/repo/src/index.ts');
    expect(html).toContain('data-activity-source-kind="attachment"');
    expect(html).toContain('data-activity-source-kind="outside-workspace"');
    expect(html).toContain('工作区外');
  });

  it('running side chat shows mark and stop, delete stays disabled', () => {
    const html = renderToStaticMarkup(
      <ActivityPanel open onOpenChange={() => undefined}
        environmentLabel="本地" workspacePath="/tmp/repo" branch="main"
        changesCount={0} onOpenTab={() => undefined}
        sideChats={[{ id: 'side-1', title: '问题', running: true }]}
        onOpenSideChat={() => undefined}
        onStopSideChat={() => undefined}
        onDeleteSideChat={() => undefined}
        t={t} />,
    );
    expect(html).toContain('data-activity-side-chat-running="side-1"');
    expect(html).toContain('data-activity-side-chat-stop="side-1"');
    expect(html).toMatch(/data-activity-side-chat-delete="side-1"[^>]*disabled/);
  });

  it('narrow overlay, real find and reload guard are wired in source', () => {
    const source = readFileSync(
      new URL('./WorkspaceTabs.tsx', import.meta.url), 'utf8');
    expect(source).not.toContain('hidden lg:flex');
    expect(source).toContain('absolute inset-y-0 right-0');
    expect(source).toContain('data-workspace-narrow');
    expect(source).toContain('ocean-workspace-matches');
    expect(source).toContain('ocean-workspace-match');
    expect(source).toContain('find_previous');
    expect(source).toContain('find_next');
    expect(source).toContain('find_unavailable');
    expect(source).toContain('data-file-editor-textarea');
    expect(source).toContain('protectedKinds');
    expect(source).toContain('canCloseTabs');
    expect(source).toContain('workspaceTabsStorageKey');
  });
});
