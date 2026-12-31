import React from 'react';
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { SideChatPane } from './SideChatPane';
import { ChatInput } from './ChatInput';
import { WorkspaceProvider } from '../../contexts/WorkspaceContext';
import { BrowserPane } from './BrowserPane';
import { SimulatorPane } from './SimulatorPane';
import zh from '../../locales/zh.json';

const t = (key: string, options?: Record<string, unknown>) => {
  const value = key.split('.').reduce<unknown>(
    (node, part) => (node as Record<string, unknown>)?.[part], zh) as string;
  return Object.entries(options ?? {}).reduce(
    (text, [name, v]) => text.replace(`{{${name}}}`, String(v)),
    value ?? key);
};

const transport = {
  api: {
    get: async () => ({ data: [] }),
    post: async () => ({}),
  },
  fetch: async () => new Response(),
} as never;

describe('Side chat tab', () => {
  const base = {
    onChatChange: () => undefined,
    parentSessionId: 'main-1',
    onCreateSession: async () => 'side-1',
    onClearChat: async () => undefined,
    permissionMode: 'auto' as const,
    selectedModelId: 'model-one',
    models: [{ id: 'model-one', name: 'model-one', provider: 'test' }],
    onModelChange: () => undefined,
    token: null,
    transport,
    search: false,
    knowledge: false,
    t,
  };

  it('renders one chat with no pill row and no internal new button', () => {
    const html = renderToStaticMarkup(
      <WorkspaceProvider token={null}><SideChatPane
        {...base}
        chat={{
          id: 's1', sessionId: 's1', title: '快速问题',
          messages: [
            { role: 'user', content: '这是什么？' },
            { role: 'assistant', content: '这是侧边回答。' },
          ],
          additionalDirectories: [], persisted: true,
          messagesLoaded: true,
        }}
        isLocal={false}
      /></WorkspaceProvider>,
    );
    expect(html).toContain('data-side-chat-pane');
    expect(html).toContain('这是什么？');
    expect(html).toContain('这是侧边回答。');
    // The composer is the main chat's ChatInput itself: same box,
    // "+" entry, context bar with permission and model — no second
    // hand-rolled side-chat input, no side-only placeholder copy.
    expect(html).toContain('data-side-chat-composer');
    expect(html).toContain('data-chat-composer');
    expect(html).toContain('data-composer-embedded');
    expect(html).toContain('data-composer-layout');
    expect(html).toContain('data-context-bar');
    expect(html).toContain('添加上下文');
    expect(html).toContain('Model One');
    expect(html).not.toContain('data-side-chat-voice');
    expect(html).not.toContain('data-side-chat-plus-menu');
    expect(html).not.toContain('快速提问');
    // One pane, one chat: no switcher pills, no new-chat button.
    expect(html).not.toContain('data-side-chat-item');
    expect(html).not.toContain('新建侧边聊天');
  });

  it('empty state explains independence and persistence', () => {
    const html = renderToStaticMarkup(
      <WorkspaceProvider token={null}><SideChatPane
        {...base}
        chat={{
          id: 'draft-1', sessionId: null, title: '', messages: [],
          additionalDirectories: [], persisted: false,
          messagesLoaded: true,
        }}
        isLocal
      /></WorkspaceProvider>,
    );
    expect(html).toContain('data-side-chat-empty');
    expect(html).toContain('不会进入主会话');
    expect(html).toContain('活动面板恢复');
  });

  it('without a main session it is unavailable and says why', () => {
    const html = renderToStaticMarkup(
      <WorkspaceProvider token={null}><SideChatPane
        {...base}
        parentSessionId={null}
        chat={{
          id: 'draft-1', sessionId: null, title: '', messages: [],
          additionalDirectories: [], persisted: false,
          messagesLoaded: true,
        }}
        isLocal={false}
      /></WorkspaceProvider>,
    );
    expect(html).toContain('data-side-chat-unavailable');
    expect(html).toContain('先发送主会话的第一条消息');
    expect(html).toContain('disabled=""');
  });

  it('loading and load-error states are explicit', () => {
    const loading = renderToStaticMarkup(
      <WorkspaceProvider token={null}><SideChatPane
        {...base}
        chat={{
          id: 's1', sessionId: 's1', title: 'q', messages: [],
          additionalDirectories: [], persisted: true,
          messagesLoaded: false,
        }}
        isLocal={false}
      /></WorkspaceProvider>,
    );
    expect(loading).toContain('data-side-chat-loading');
    const failed = renderToStaticMarkup(
      <WorkspaceProvider token={null}><SideChatPane
        {...base}
        onRetryLoad={() => undefined}
        chat={{
          id: 's1', sessionId: 's1', title: 'q', messages: [],
          additionalDirectories: [], persisted: true,
          messagesLoaded: false, loadError: 'boom',
        }}
        isLocal={false}
      /></WorkspaceProvider>,
    );
    expect(failed).toContain('data-side-chat-load-error');
    expect(failed).toContain('boom');
    expect(failed).toContain('重试');
  });

  it('side composer carries the same markers as the main composer', () => {
    const markers = [
      'data-chat-composer', 'data-composer-layout', 'data-composer-editor',
      'data-composer-left', 'data-composer-right', 'data-context-bar',
    ];
    const main = renderToStaticMarkup(
      <WorkspaceProvider token={null}>
        <ChatInput
          localInput="" setLocalInput={() => undefined}
          attachments={[]} addFiles={() => undefined}
          removeFile={() => undefined}
          isModelDropdownOpen={false}
          setIsModelDropdownOpen={() => undefined}
          isSearchMode={false} setIsSearchMode={() => undefined}
          isKnowledgeMode={false} setIsKnowledgeMode={() => undefined}
          onFormSubmit={() => undefined} handleStop={() => undefined}
          isLoading={false} models={base.models}
          selectedModelId="model-one"
          setSelectedModelId={() => undefined}
          textAreaRef={React.createRef<HTMLTextAreaElement>()}
          t={t} environment="cloud" hideContextPickers
          initialPermissionMode="auto"
        />
      </WorkspaceProvider>);
    const side = renderToStaticMarkup(
      <WorkspaceProvider token={null}>
        <SideChatPane
          {...base}
          chat={{
            id: 's1', sessionId: 's1', title: 'q',
            messages: [{ role: 'user', content: 'q' }],
            additionalDirectories: [], persisted: true,
            messagesLoaded: true,
          }}
          isLocal={false}
        />
      </WorkspaceProvider>);
    for (const marker of markers) {
      expect(main).toContain(marker);
      expect(side).toContain(marker);
    }
    // Permission tier and model picker ride the context bar in both;
    // environment/folder/branch pickers hide in both after sending.
    for (const html of [main, side]) {
      expect(html).toContain('Model One');
      expect(html).not.toContain('data-environment-selector');
      expect(html).not.toContain('data-branch-pill');
    }
    // Only the side composer is embedded in its pane; the main
    // composer keeps the conversation-column layout.
    expect(side).toContain('data-composer-embedded');
    expect(main).not.toContain('data-composer-embedded');
  });
});

describe('Browser tab', () => {
  it('cloud offers URL preview with the servers menu', () => {
    const html = renderToStaticMarkup(
      <BrowserPane isLocal={false} permissionMode="auto" t={t} />,
    );
    expect(html).toContain('data-browser-pane');
    expect(html).toContain('aria-label="服务器"');
    expect(html).toContain('localhost:5173');
  });

  it('local without bridge still offers URL preview', () => {
    const html = renderToStaticMarkup(
      <BrowserPane isLocal workspacePath="/tmp/repo"
        permissionMode="auto" t={t} />,
    );
    expect(html).toContain('data-browser-pane');
    expect(html).toContain('localhost:5173');
  });
});

describe('iOS Simulator tab', () => {
  it('without a bridge it guides instead of pretending to embed', () => {
    const html = renderToStaticMarkup(<SimulatorPane t={t} />);
    expect(html).toContain('data-simulator-unavailable');
    expect(html).toContain('不嵌入模拟器');
    expect(html).toContain('安装 Xcode');
  });

  it('with a bridge it renders menus, selector and phone frame', () => {
    const html = renderToStaticMarkup(
      <SimulatorPane
        bridge={{
          localChat: async () => undefined,
          cancelLocalChat: async () => undefined,
          respondLocalApproval: async () => true,
          onLocalChatEvent: () => () => undefined,
          getLocalSimulator: async () => ({
            platform: 'darwin', available: true, devices: [],
          }),
        }}
        t={t}
      />,
    );
    expect(html).toContain('data-simulator-pane');
    expect(html).toContain('data-simulator-menu="edit"');
    expect(html).toContain('data-simulator-menu="device"');
    expect(html).toContain('data-simulator-menu="view"');
    expect(html).toContain('data-simulator-select');
    expect(html).toContain('data-simulator-phone');
    expect(html).toContain('Install the simulator');
    expect(html).toContain('Open Xcode');
    expect(html).toContain('simctl 没有主屏幕/旋转控制');
  });
});


describe('right-sidebar boundary surfaces (integrate batch 4)', () => {
  it('browser empty state can type a URL on cloud and local alike', () => {
    for (const isLocal of [false, true]) {
      const html = renderToStaticMarkup(
        <BrowserPane isLocal={isLocal} permissionMode="auto" t={t} />,
      );
      expect(html).toContain('data-browser-address');
      expect(html).toContain('data-browser-go');
      expect(html).toContain('在上方输入网址即可在此预览');
    }
    const source = readFileSync(
      new URL('./BrowserPane.tsx', import.meta.url), 'utf8');
    expect(source).toContain('sandbox={BROWSER_IFRAME_SANDBOX}');
    expect(source).toContain('will-navigate');
    expect(source).toContain('new-window');
    expect(source).toContain('did-fail-load');
    expect(source).toContain('data-browser-load-failed');
    expect(source).toContain('iframe_nav_note');
  });

  it('simulator screenshot carries device/time and stale marking', () => {
    const source = readFileSync(
      new URL('./SimulatorPane.tsx', import.meta.url), 'utf8');
    expect(source).toContain('data-simulator-screenshot-meta');
    expect(source).toContain('data-simulator-screenshot-stale');
    expect(source).toContain('simulatorScreenshotStale');
    expect(source).toContain('refresh(true)');
    expect(source).toContain('refresh_retake');
  });

  it('side chat stop is registered beyond the pane mount', () => {
    const source = readFileSync(
      new URL('./SideChatPane.tsx', import.meta.url), 'utf8');
    expect(source).toContain('registerSideChatStop(chat.id, stop)');
    expect(source).toContain('useState(Boolean(chat.running))');
    expect(source).toContain('data-side-chat-running');
    expect(source).toContain('data-side-chat-stop');
  });
});
