import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { NodeStatusIndicator, nodeStatusKeys } from './NodeStatusIndicator';
import zh from '../locales/zh.json';
import en from '../locales/en.json';

const lookup = (locale: unknown, key: string) => key.split('.').reduce<unknown>(
  (node, part) => (node as Record<string, unknown>)?.[part], locale) as string;

describe('nodeStatusKeys', () => {
  it('names the CLI daemon connection, not a vague node state', () => {
    for (const locale of [zh, en]) {
      for (const state of ['online', 'offline', 'unknown'] as const) {
        for (const desktop of [false, true]) {
          const keys = nodeStatusKeys(state, desktop);
          for (const key of [keys.label, keys.full, keys.hint]) {
            expect(lookup(locale, key), key).toBeTruthy();
          }
        }
      }
    }
    expect(zh.node.offline).not.toContain('离线');
    expect(en.node.offline).not.toContain('off');
  });

  it('desktop offline copy says local execution is unaffected', () => {
    const desktop = nodeStatusKeys('offline', true);
    const web = nodeStatusKeys('offline', false);
    expect(desktop.hint).not.toBe(web.hint);
    expect(lookup(zh, desktop.hint)).toContain('本机执行不受影响');
    expect(lookup(en, desktop.hint)).toContain('unaffected');
    // The web hint explains what the daemon is for instead of implying
    // local execution is gated on it.
    expect(lookup(zh, web.hint)).toContain('云端会话');
    expect(lookup(zh, web.hint)).not.toContain('以启用本地执行');
  });

  it('unknown is its own state, not offline', () => {
    expect(nodeStatusKeys('unknown', true).label).toBe('node.unknown');
    expect(zh.node.unknown).toContain('未知');
  });

  it('renders nothing before the first status answer', () => {
    expect(renderToStaticMarkup(<NodeStatusIndicator token={null} />)).toBe('');
    expect(renderToStaticMarkup(
      <NodeStatusIndicator token="t" isDesktopApp />,
    )).toBe('');
  });
});
