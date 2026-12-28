import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, it, expect, vi } from 'vitest';
import {
  BranchListPanel, BranchSelector, WhereToWorkPanel,
  type BranchControl,
} from './BranchSelector';
import zh from '../../locales/zh.json';
import en from '../../locales/en.json';

const makeT = (locale: unknown) => (key: string) => {
  const value = key.split('.').reduce<unknown>(
    (node, part) => (node as Record<string, unknown>)?.[part], locale);
  return typeof value === 'string' ? value : key;
};
const t = makeT(en);

const control = (overrides: Partial<BranchControl> = {}): BranchControl => ({
  label: 'main',
  branches: ['main', 'feat/memory-sensitive-switch', 'fix/easy-batch'],
  selectedBranch: 'main',
  worktreeEnabled: false,
  onSelectBranch: () => undefined,
  onWorktreeChange: () => undefined,
  ...overrides,
});

describe('BranchSelector pill', () => {
  it('shows the branch with a branch icon before the first message', () => {
    const html = renderToStaticMarkup(
      <BranchSelector control={control()} t={t} />);
    expect(html).toContain('data-branch-pill');
    expect(html).toContain('aria-label="Branch: main"');
    expect(html).toContain('>main<');
    expect(html).not.toContain('disabled');
    // Panel stays closed until the pill is clicked.
    expect(html).not.toContain('data-where-to-work');
  });

  it('locks after the first message as a read-only identifier', () => {
    const html = renderToStaticMarkup(
      <BranchSelector
        control={control({
          label: 'ocean/session-abc',
          onSelectBranch: undefined,
          onWorktreeChange: undefined,
        })}
        t={t} />);
    expect(html).toContain('data-branch-pill');
    expect(html).toContain('ocean/session-abc');
    expect(html).toContain('disabled');
    expect(html).toContain(
      'Branch is picked before the first message and locked after sending');
  });

  it('detached HEAD with no pick still renders a truthful pill', () => {
    const html = renderToStaticMarkup(
      <BranchSelector
        control={control({ label: undefined, selectedBranch: undefined })}
        t={t} />);
    expect(html).toContain('detached HEAD');
  });
});

describe('WhereToWorkPanel', () => {
  it('has the New worktree switch and the Branch row with current pick', () => {
    const onWorktreeChange = vi.fn();
    const onOpenBranches = vi.fn();
    const panel = WhereToWorkPanel({
      control: control({ worktreeEnabled: true, onWorktreeChange }),
      label: 'main',
      onOpenBranches,
      t,
    });
    const html = renderToStaticMarkup(panel);
    expect(html).toContain('data-where-to-work');
    expect(html).toContain('Where to work');
    expect(html).toContain('New worktree');
    expect(html).toContain('data-new-worktree-row');
    expect(html).toContain('role="switch"');
    expect(html).toContain('aria-checked="true"');
    expect(html).toContain('data-branch-row');
    expect(html).toContain('>Branch<');
    expect(html).toContain('>main<');

    const rows = React.Children.toArray(panel.props.children) as
      React.ReactElement<any>[];
    const switchRow = rows.find(row => row.props['data-new-worktree-row']);
    switchRow?.props.onClick();
    expect(onWorktreeChange).toHaveBeenCalledWith(false);
    const branchRow = rows.find(row => row.props['data-branch-row']);
    branchRow?.props.onClick();
    expect(onOpenBranches).toHaveBeenCalled();
  });
});

describe('BranchListPanel', () => {
  it('search box on top, check on the picked branch, hover highlight rows', () => {
    const html = renderToStaticMarkup(
      <BranchListPanel control={control()} query=""
        onQueryChange={() => undefined} onSelect={() => undefined} t={t} />);
    expect(html).toContain('data-branch-picker');
    expect(html).toContain('placeholder="Search branches"');
    expect(html).toContain('data-branch-option="main"');
    expect(html).toContain('feat/memory-sensitive-switch');
    expect(html).toContain('aria-selected:bg-muted');
    // Exactly one check (the picked branch).
    expect(html.match(/lucide-check/g)).toHaveLength(1);
  });

  it('filters by the search query', () => {
    const html = renderToStaticMarkup(
      <BranchListPanel control={control()} query="easy"
        onQueryChange={() => undefined} onSelect={() => undefined} t={t} />);
    expect(html).toContain('fix/easy-batch');
    expect(html).not.toContain('feat/memory-sensitive-switch');
  });

  it('keeps branch copy complete in both locales', () => {
    for (const locale of [zh, en] as any[]) {
      expect(locale.chat.local.where_to_work).toBeTruthy();
      expect(locale.chat.local.new_worktree).toBeTruthy();
      expect(locale.chat.local.branch).toBeTruthy();
      expect(locale.chat.local.search_branches).toBeTruthy();
      expect(locale.chat.local.branch_search_empty).toBeTruthy();
      expect(locale.chat.local.branch_locked).toBeTruthy();
      expect(locale.chat.local.branch_detached).toBeTruthy();
      expect(locale.chat.local.worktree).toBe('Worktree');
      expect(locale.chat.local.worktree_toggle).toBeUndefined();
    }
    expect((en as any).chat.local.where_to_work).toBe('Where to work');
    expect((en as any).chat.local.new_worktree).toBe('New worktree');
    expect((en as any).chat.local.search_branches).toBe('Search branches');
  });
});
