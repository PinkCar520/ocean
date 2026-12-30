import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { TerminalPane } from './TerminalPane';
import { FilePane } from './FilePane';
import { CloudFilePane } from './CloudFilePane';
import zh from '../../locales/zh.json';
import en from '../../locales/en.json';

const t = (key: string, options?: Record<string, unknown>) => {
  const value = key.split('.').reduce<unknown>(
    (node, part) => (node as Record<string, unknown>)?.[part], zh) as string;
  return Object.entries(options ?? {}).reduce(
    (text, [name, v]) => text.replace(`{{${name}}}`, String(v)), value ?? key);
};

const bridge = {
  localChat: async () => undefined,
  cancelLocalChat: async () => undefined,
  respondLocalApproval: async () => true,
  onLocalChatEvent: () => () => undefined,
  startLocalTerminal: async () => ({ id: 't', shell: '/bin/zsh', cwd: '/tmp/repo' }),
  onLocalTerminalEvent: () => () => undefined,
};

describe('terminal/file panes', () => {
  it('terminal opens straight into the shell: no start button, no input box, no header', () => {
    const html = renderToStaticMarkup(
      <TerminalPane bridge={bridge} workspacePath="/tmp/repo"
        sessionKey="s1" t={t} />,
    );
    expect(html).toContain('data-terminal-pane');
    expect(html).toContain('data-terminal-host');
    // Always-light surface with black text, in both themes.
    expect(html).toContain('bg-terminal-pane-surface');
    expect(html).toContain('text-terminal-pane-foreground');
    expect(html).not.toContain('>启动终端<');
    // No clear/restart ghost buttons and no substitute controls:
    // those actions live in the context menu / clear shortcut, so
    // the resting pane renders no button at all.
    expect(html).not.toContain('<button');
    expect(html).not.toContain('aria-label="清屏"');
    expect(html).not.toContain('aria-label="重新启动终端"');
    expect(html).not.toContain('无 TTY');
    expect(html).not.toContain('<input');
    expect(html).not.toContain('/bin/zsh');
    expect(html).not.toContain('/tmp/repo');
  });

  it('terminal pane is explicit when unavailable (web / cloud / unbound)', () => {
    const html = renderToStaticMarkup(<TerminalPane t={t} />);
    expect(html).toContain('终端需要 Desktop');
    expect(html).toContain('云端会话没有本地终端');
    expect(html).toContain('data-terminal-unavailable');
    expect(html).not.toContain('data-terminal-host');
  });

  it('terminal copy exists in both locales with no start/no-TTY remnants', () => {
    for (const locale of [zh, en]) {
      const panes = (locale as any).chat.local.panes;
      expect(panes.terminal_exited).toContain('{{code}}');
      expect(panes.terminal_restart).toBeTruthy();
      expect(panes.terminal_error).toContain('{{message}}');
      expect(panes.terminal_start).toBeUndefined();
      expect(panes.terminal_no_pty).toBeUndefined();
      expect(panes.terminal_confirm).toBeUndefined();
    }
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
