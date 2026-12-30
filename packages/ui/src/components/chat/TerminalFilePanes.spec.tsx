import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { TerminalPane, stripAnsi } from './TerminalPane';
import { FilePane } from './FilePane';
import { CloudFilePane } from './CloudFilePane';
import zh from '../../locales/zh.json';

const t = (key: string, options?: Record<string, unknown>) => {
  const value = key.split('.').reduce<unknown>(
    (node, part) => (node as Record<string, unknown>)?.[part], zh) as string;
  return Object.entries(options ?? {}).reduce(
    (text, [name, v]) => text.replace(`{{${name}}}`, String(v)), value ?? key);
};

describe('A7 terminal/file panes', () => {
  it('stripAnsi removes escapes and normalizes newlines', () => {
    expect(stripAnsi('\u001b[31mred\u001b[0m\r\nnext\r')).toBe('red\nnext\n');
  });

  it('terminal pane offers a real start when bridge and workspace exist', () => {
    const html = renderToStaticMarkup(
      <TerminalPane
        bridge={{
          localChat: async () => undefined,
          cancelLocalChat: async () => undefined,
          respondLocalApproval: async () => true,
          onLocalChatEvent: () => () => undefined,
          startLocalTerminal: async () => ({ id: 't', shell: '/bin/sh', cwd: '/tmp/repo' }),
          onLocalTerminalEvent: () => () => undefined,
        }}
        workspacePath="/tmp/repo"
        permissionMode="manual"
        t={t}
      />,
    );
    expect(html).toContain('启动终端');
    expect(html).toContain('无 TTY');
  });

  it('terminal pane is explicit when unavailable (web / unbound)', () => {
    const html = renderToStaticMarkup(
      <TerminalPane permissionMode="auto" t={t} />,
    );
    expect(html).toContain('终端需要 Desktop');
    expect(html).toContain('云端会话没有本地终端');
    expect(html).toContain('data-terminal-unavailable');
    expect(html).not.toContain('启动终端');
  });

  it('file pane without a loader states the unbound reason, no editor', () => {
    const html = renderToStaticMarkup(
      <FilePane emptyReason="unbound-local" t={t} />,
    );
    expect(html).toContain('本地会话尚未绑定文件夹');
    expect(html).toContain('未打开文件');
    expect(html).not.toContain('暂无文件');
    expect(html).not.toContain('No file open');
    expect(html).not.toContain('<textarea');
  });

  it('cloud file pane without a binding states the cloud reason', () => {
    const html = renderToStaticMarkup(
      <FilePane surface="cloud" emptyReason="unbound-cloud" t={t} />,
    );
    expect(html).toContain('云端会话尚未绑定仓库');
    expect(html).toContain('只读');
  });

  it('cloud file pane renders the read-only bound workspace section', () => {
    const html = renderToStaticMarkup(
      <CloudFilePane sessionId="s1" apiGet={async <T,>() => ({}) as T} t={t} />,
    );
    expect(html).toContain('data-cloud-file-pane');
    expect(html).toContain('data-file-pane');
    expect(html).toContain('未打开文件');
  });
});
