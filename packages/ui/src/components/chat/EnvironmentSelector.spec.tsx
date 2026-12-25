import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, it, expect, vi } from 'vitest';
import {
  EnvironmentMenuEntry, EnvironmentSelector, WorktreeMenuItem,
  type EnvironmentOption,
} from './EnvironmentSelector';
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
      <EnvironmentSelector environment="cloud" onChange={() => undefined} t={t} />);
    expect(html).toContain('data-environment-selector');
    expect(html).toContain('aria-label="运行环境: 云端"');
    expect(html).toContain('云端');
    // Single selector, not the old cloud/local dual pill.
    expect(html).not.toContain('aria-pressed');
    expect(html).not.toContain('本地');
    expect(html).not.toContain('disabled');
  });

  it('shows this machine as the current environment when local is picked', () => {
    const html = renderToStaticMarkup(
      <EnvironmentSelector environment="local"
        options={[
          { environment: 'cloud' },
          { environment: 'local', hostName: 'MacBook', online: true },
        ]}
        onChange={() => undefined} t={t} />);
    expect(html).toContain('aria-label="运行环境: 本地"');
    expect(html).toContain('本地');
  });

  it('worktree row is one word with a switch that toggles in place', () => {
    const onChange = vi.fn();
    // Radix menu items need a live Menu context; assert on the tree.
    const item = WorktreeMenuItem({ enabled: false, onChange, t });
    expect(item.props['data-worktree-menu-item']).toBe(true);
    const text = JSON.stringify(item.props.children, (key, value) =>
      key === 'type' || key === '_owner' ? undefined : value);
    expect(text).toContain('Worktree');
    expect(text).not.toContain('并行会话');
    const findSwitch = (node: unknown): any => {
      if (!node || typeof node !== 'object') return undefined;
      const element = node as React.ReactElement<any>;
      if (element.props?.role === 'switch') return element;
      for (const child of React.Children.toArray(element.props?.children)) {
        const found = findSwitch(child);
        if (found) return found;
      }
      return undefined;
    };
    expect(findSwitch(item).props['aria-checked']).toBe(false);
    const preventDefault = vi.fn();
    item.props.onSelect({ preventDefault });
    expect(preventDefault).toHaveBeenCalled();
    expect(onChange).toHaveBeenCalledWith(true);
    const onItem = WorktreeMenuItem({ enabled: true, onChange, t });
    expect(findSwitch(onItem).props['aria-checked']).toBe(true);
    // Copy is the single word in both locales; the long resident
    // checkbox copy is gone.
    for (const locale of [zh, en] as any[]) {
      expect(locale.chat.local.worktree).toBe('Worktree');
      expect(locale.chat.local.worktree_toggle).toBeUndefined();
      expect(locale.chat.local.worktree_commit_remove).toBeTruthy();
      expect(locale.chat.local.worktree_remove_dirty_desc).toContain('{{branch}}');
      expect(locale.chat.local.worktree_remove_clean_desc).toContain('{{branch}}');
    }
  });

  it('locks after the first message with the reason in the tooltip', () => {
    const html = renderToStaticMarkup(
      <EnvironmentSelector environment="local" t={t} />);
    expect(html).toContain('data-environment-selector');
    expect(html).toContain('aria-label="运行环境: 本地"');
    expect(html).toContain('disabled');
    expect(html).toContain('环境在首条消息前选定，发出后锁定');
  });
});
