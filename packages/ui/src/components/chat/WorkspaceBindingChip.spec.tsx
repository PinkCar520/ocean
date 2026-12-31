import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, it, expect, vi } from 'vitest';
import {
  BindingMenuView, BindingPickerView, WorkspaceBindingChipView,
} from './WorkspaceBindingChip';
import { TooltipProvider } from '../ui/tooltip';
import {
  bindingChipDisplay, bindingStateFromServer, unboundBindingState,
} from '../../lib/workspace-binding';
import zh from '../../locales/zh.json';
import en from '../../locales/en.json';

const makeT = (locale: unknown) => (key: string, options?: Record<string, unknown>) => {
  const value = key.split('.').reduce<unknown>(
    (node, part) => (node as Record<string, unknown>)?.[part], locale) as string;
  return typeof value === 'string'
    ? value.replace(/\{\{(\w+)\}\}/g, (_, name) => String(options?.[name] ?? ''))
    : key;
};
const t = makeT(zh);
const noop = () => undefined;

describe('WorkspaceBindingChipView', () => {
  it('shows the bind button while unbound', () => {
    const html = renderToStaticMarkup(
      <TooltipProvider><WorkspaceBindingChipView t={t} display={bindingChipDisplay(unboundBindingState)} /></TooltipProvider>);
    expect(html).toContain('绑定仓库');
  });

  it('shows label and branch while bound', () => {
    const state = bindingStateFromServer(
      { environment: 'cloud', repositoryId: 'r1', branch: 'main' }, 'ocean');
    const html = renderToStaticMarkup(
      <TooltipProvider><WorkspaceBindingChipView t={t} display={bindingChipDisplay(state)} /></TooltipProvider>);
    expect(html).toContain('ocean');
    expect(html).toContain('main');
    expect(html).toContain('data-context-label="folder"');
    expect(html).toContain('data-context-label="branch"');
    expect(html).toContain('data-context-compact-icon');
    expect(html).toContain('aria-label="云端仓库: ocean; 分支: main"');
    expect(html.match(/data-state="closed"/g)).toHaveLength(3);
    expect(html).not.toContain('绑定已失效');
  });

  it('shows the stale warning face', () => {
    const state = bindingStateFromServer(
      { environment: 'local', branch: 'dev', stale: true });
    const html = renderToStaticMarkup(
      <TooltipProvider><WorkspaceBindingChipView t={t} display={bindingChipDisplay(state)} /></TooltipProvider>);
    expect(html).toContain('绑定已失效');
    expect(html).toContain('dev');
    expect(html).toContain('text-status-warning');
  });
});

describe('BindingPickerView', () => {
  it('groups cloud and local choices and disables url-only repositories', () => {
    const html = renderToStaticMarkup(
      <BindingPickerView t={t} loading={false} error={false} onPick={noop}
        repositories={[
          { id: 'a', name: 'ocean', defaultBranch: 'main', available: true },
          { id: 'b', name: 'remote-only', defaultBranch: 'dev', available: false },
        ]}
        workspaces={[{ id: 'w1', name: 'desk' }]} />);
    expect(html).toContain('云端仓库');
    expect(html).toContain('本地文件夹');
    expect(html).toContain('ocean');
    expect(html).toContain('desk');
    expect(html).toContain('不可用');
    expect(html).toContain('disabled=""');
    expect(html).not.toContain('项目');
  });

  it('draft mode is a cloud repository picker with an explicit no-bind choice', () => {
    const html = renderToStaticMarkup(
      <BindingPickerView t={t} loading={false} error={false} onPick={noop}
        cloudOnly onPickNone={noop}
        repositories={[
          { id: 'a', name: 'ocean', defaultBranch: 'main', available: true },
        ]}
        workspaces={[{ id: 'w1', name: 'desk' }]} />);
    expect(html).toContain('云端仓库');
    expect(html).toContain('ocean');
    expect(html).toContain('不绑定仓库');
    expect(html).toContain('不选也可直接发送');
    expect(html).not.toContain('本地文件夹');
    expect(html).not.toContain('desk');
  });
});

describe('BindingPickerView load failure', () => {
  it('keeps no-bind and a working retry instead of replacing the picker', () => {
    const onPickNone = vi.fn();
    const onRetry = vi.fn();
    const view = BindingPickerView({
      t, loading: false, error: true, onPick: noop,
      cloudOnly: true, onPickNone, onRetry,
      repositories: [], workspaces: [],
    });
    const html = renderToStaticMarkup(view);
    expect(html).toContain('加载失败，请重试');
    expect(html).toContain('不绑定仓库');
    expect(html).toContain('重试');
    // Both actions are real buttons wired to their handlers.
    const buttons: Array<React.ReactElement<any>> = [];
    const walk = (node: unknown) => {
      if (!node || typeof node !== 'object') return;
      const element = node as React.ReactElement<any>;
      if (element.type === 'button') buttons.push(element);
      React.Children.toArray(element.props?.children).forEach(walk);
    };
    walk(view);
    expect(buttons).toHaveLength(2);
    buttons[0].props.onClick();
    buttons[1].props.onClick();
    expect(onPickNone).toHaveBeenCalledTimes(1);
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});

describe('BindingMenuView', () => {
  it('offers change, branch and unbind while bound', () => {
    const display = bindingChipDisplay(bindingStateFromServer(
      { environment: 'cloud', repositoryId: 'r1', branch: 'main' }, 'ocean'));
    const html = renderToStaticMarkup(
      <BindingMenuView t={t} display={display}
        onRebind={noop} onChangeBranch={noop} onUnbind={noop} />);
    expect(html).toContain('换仓');
    expect(html).toContain('改分支');
    expect(html).toContain('解绑');
  });

  it('offers rebind and unbind while stale, without branch editing', () => {
    const display = bindingChipDisplay(bindingStateFromServer(
      { environment: 'cloud', branch: 'main', stale: true }));
    const html = renderToStaticMarkup(
      <BindingMenuView t={t} display={display}
        onRebind={noop} onChangeBranch={noop} onUnbind={noop} />);
    expect(html).toContain('重新绑定');
    expect(html).toContain('解绑');
    expect(html).not.toContain('改分支');
  });
});

describe('binding locales', () => {
  it('keeps en and zh binding keys in sync', () => {
    const keys = (value: unknown, prefix = ''): string[] =>
      value && typeof value === 'object'
        ? Object.entries(value as Record<string, unknown>)
            .flatMap(([key, child]) => keys(child, `${prefix}${key}.`))
        : [prefix];
    expect(keys(en.chat.binding).sort()).toEqual(keys(zh.chat.binding).sort());
  });
});
