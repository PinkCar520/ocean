import { renderToStaticMarkup } from 'react-dom/server';
import { describe, it, expect } from 'vitest';
import { EnvironmentSelector } from './EnvironmentSelector';
import zh from '../../locales/zh.json';
import en from '../../locales/en.json';

const makeT = (locale: unknown) => (key: string) => {
  const value = key.split('.').reduce<unknown>(
    (node, part) => (node as Record<string, unknown>)?.[part], locale);
  return typeof value === 'string' ? value : key;
};
const t = makeT(zh);

describe('EnvironmentSelector (#12)', () => {
  it('is a single selector before the first message, opening a cloud/local menu', () => {
    const html = renderToStaticMarkup(
      <EnvironmentSelector environment="local" onChange={() => undefined} t={t} />);
    // One trigger showing the current environment; the other option
    // lives in the (closed) menu, not as a second pill beside it.
    expect(html.match(/<button/g)).toHaveLength(1);
    expect(html).toContain('本地');
    expect(html).not.toContain('>云端<');
    expect(html).toContain('aria-haspopup="menu"');
    expect(html).toContain('aria-label="运行环境: 本地"');
    expect(html).toContain('在本机运行');
    expect(html).not.toContain('disabled=""');
  });

  it('locks to the chosen environment after the first message', () => {
    const html = renderToStaticMarkup(
      <EnvironmentSelector environment="cloud" t={t} />);
    expect(html).toContain('云端');
    expect(html).not.toContain('>本地<');
    expect(html).toContain('首条消息前选定');
  });

  it('keeps environment and folder copy separate in both locales', () => {
    for (const locale of [zh, en] as any[]) {
      expect(locale.chat.local.environment.cloud_desc).toBeTruthy();
      expect(locale.chat.local.environment.local_desc).toBeTruthy();
      expect(locale.chat.local.environment.locked).toBeTruthy();
      expect(locale.chat.local.environment.label).toBeTruthy();
    }
  });
});
