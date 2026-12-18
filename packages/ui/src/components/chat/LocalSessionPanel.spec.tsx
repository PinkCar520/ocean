import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { LocalSessionPanel } from './LocalSessionPanel';
import zh from '../../locales/zh.json';

const t = (key: string) => key.split('.').reduce<unknown>(
  (node, part) => (node as Record<string, unknown>)?.[part], zh) as string;

describe('LocalSessionPanel', () => {
  it('renders the local run entry when a bridge is present', () => {
    const html = renderToStaticMarkup(
      <LocalSessionPanel
        bridge={{
          localChat: async () => undefined,
          cancelLocalChat: async () => undefined,
          respondLocalApproval: async () => true,
          onLocalChatEvent: () => () => undefined,
        }}
        workspacePaths={['/tmp/repo']}
        sessionId="s1"
        spaceId="work"
        permissionMode="auto"
        client={{ post: async <T,>() => ({}) as T }}
        t={t}
      />,
    );
    expect(html).toContain('本地运行');
  });
});
