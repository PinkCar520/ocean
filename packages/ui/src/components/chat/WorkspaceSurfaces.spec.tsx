import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { SideChatPane } from './SideChatPane';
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
  it('renders independent messages, input, plus and voice', () => {
    const html = renderToStaticMarkup(
      <SideChatPane
        chats={[{
          id: 's1', title: '快速问题',
          messages: [
            { role: 'user', content: '这是什么？' },
            { role: 'assistant', content: '这是侧边回答。' },
          ],
          additionalDirectories: [],
        }]}
        activeId="s1"
        onChatsChange={() => undefined}
        onActiveChange={() => undefined}
        isLocal={false}
        permissionMode="auto"
        selectedModelId="auto"
        token={null}
        transport={transport}
        search={false}
        knowledge={false}
        t={t}
      />,
    );
    expect(html).toContain('data-side-chat-pane');
    expect(html).toContain('这是什么？');
    expect(html).toContain('这是侧边回答。');
    expect(html).toContain('快速提问');
    expect(html).toContain('data-side-chat-voice');
    expect(html).toContain('添加上下文');
  });

  it('empty state says it never enters the main session', () => {
    const html = renderToStaticMarkup(
      <SideChatPane
        chats={[]} activeId={null}
        onChatsChange={() => undefined}
        onActiveChange={() => undefined}
        isLocal permissionMode="manual" selectedModelId="auto"
        token={null} transport={transport} search={false}
        knowledge={false} t={t}
      />,
    );
    expect(html).toContain('不会进入主会话');
  });
});

describe('Browser tab', () => {
  it('cloud explains the missing dev server and offers URL preview', () => {
    const html = renderToStaticMarkup(
      <BrowserPane isLocal={false} permissionMode="auto" t={t} />,
    );
    expect(html).toContain('data-browser-pane');
    expect(html).toContain('data-browser-cloud-note');
    expect(html).toContain('云端会话没有本地 dev server');
    expect(html).toContain('localhost:5173');
  });

  it('local without bridge says detection needs Desktop', () => {
    const html = renderToStaticMarkup(
      <BrowserPane isLocal workspacePath="/tmp/repo"
        permissionMode="auto" t={t} />,
    );
    expect(html).toContain('dev server 探测需要 Desktop');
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
