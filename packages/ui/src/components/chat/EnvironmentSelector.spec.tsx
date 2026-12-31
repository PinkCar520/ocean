import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, it, expect } from 'vitest';
import {
  EnvironmentMenuEntry, EnvironmentSelector,
  type EnvironmentOption,
} from './EnvironmentSelector';
import { TooltipProvider } from '../ui/tooltip';
import zh from '../../locales/zh.json';
import en from '../../locales/en.json';

const makeT = (locale: unknown) => (key: string) => {
  const value = key.split('.').reduce<unknown>(
    (node, part) => (node as Record<string, unknown>)?.[part], locale);
  return typeof value === 'string' ? value : key;
};
const t = makeT(zh);

const render = (props: {
  environment: 'cloud' | 'local';
  options?: EnvironmentOption[];
}) => renderToStaticMarkup(<EnvironmentMenuEntry {...props} t={t} />);

describe('EnvironmentMenuEntry (#12)', () => {
  it('is a menu entry showing the current environment, not a resident pill', () => {
    const html = render({ environment: 'cloud' });
    expect(html).toContain('运行环境');
    expect(html).toContain('云端');
    expect(html).not.toContain('aria-pressed');
    expect(html).not.toContain('<button');
  });

  it('shows the machine name for a local host option (Desktop list)', () => {
    const html = render({
      environment: 'local',
      options: [
        { environment: 'cloud' },
        { environment: 'local', hostName: 'MacBook', online: true },
      ],
    });
    expect(html).toContain('MacBook');
  });

  it('Web without a host defaults to cloud with no locked fake local', () => {
    const html = render({
      environment: 'cloud',
      options: [{ environment: 'cloud' }],
    });
    expect(html).toContain('云端');
    expect(html).not.toContain('本地');
  });

  it('keeps environment copy complete in both locales', () => {
    for (const locale of [zh, en] as any[]) {
      expect(locale.chat.local.environment.cloud_desc).toBeTruthy();
      expect(locale.chat.local.environment.local_desc).toBeTruthy();
      expect(locale.chat.local.environment.label).toBeTruthy();
      expect(locale.chat.local.environment.locked).toBeTruthy();
      // Option rows show the name only; the offline / Desktop-only
      // subtitles were removed with their copy.
      expect(locale.chat.local.environment.host_offline).toBeUndefined();
      expect(locale.chat.local.environment.host_desktop_only).toBeUndefined();
      expect(locale.chat.local.environment.connect_desktop).toBeTruthy();
      expect(locale.chat.local.environment.connect_desktop_desc).toBeTruthy();
    }
  });
});

describe('EnvironmentSelector (Desktop context bar)', () => {
  it('is a single selector showing the current environment before the first message', () => {
    const html = renderToStaticMarkup(
      <TooltipProvider><EnvironmentSelector environment="cloud" onChange={() => undefined} t={t} /></TooltipProvider>);
    expect(html).toContain('data-environment-selector');
    expect(html).toContain('aria-label="运行环境: 云端"');
    expect(html).toContain('云端');
    // Single selector, not the old cloud/local dual pill.
    expect(html).not.toContain('aria-pressed');
    expect(html).not.toContain('本地');
    expect(html).not.toContain('disabled');
    expect(html).toContain('data-state="closed"');
  });

  it('shows this machine as the current environment when local is picked', () => {
    const html = renderToStaticMarkup(
      <TooltipProvider><EnvironmentSelector environment="local"
        options={[
          { environment: 'cloud' },
          { environment: 'local', hostName: 'MacBook', online: true },
        ]}
        onChange={() => undefined} t={t} /></TooltipProvider>);
    expect(html).toContain('aria-label="运行环境: 本地"');
    expect(html).toContain('本地');
  });

  it('locks after the first message with the reason in the tooltip', () => {
    const html = renderToStaticMarkup(
      <TooltipProvider><EnvironmentSelector environment="local" t={t} /></TooltipProvider>);
    expect(html).toContain('data-environment-selector');
    expect(html).toContain('aria-label="运行环境: 本地"');
    expect(html).toContain('disabled');
    expect(html).toContain('data-state="closed"');
  });
});
