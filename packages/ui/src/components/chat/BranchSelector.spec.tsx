import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, it, expect, vi } from 'vitest';
import {
  BranchListPanel, BranchSelector, WhereToWorkPanel,
  type BranchControl,
} from './BranchSelector';
import {
  DropdownMenuItem, DropdownMenuSub, DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from '../ui/dropdown-menu';
import { TooltipProvider } from '../ui/tooltip';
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

const wherePanel = (overrides: Partial<BranchControl> = {}) =>
  WhereToWorkPanel({
    control: control(overrides),
    label: 'main',
    subOpen: false,
    onSubOpenChange: () => undefined,
    query: '',
    onQueryChange: () => undefined,
    onSelectBranch: () => undefined,
    autoFocusSearch: false,
    branchRowRef: React.createRef<HTMLDivElement>(),
    searchInputRef: React.createRef<HTMLInputElement>(),
    onBranchRowKeyDown: () => undefined,
    onBranchRowClick: () => undefined,
    t,
  });

describe('BranchSelector pill', () => {
  it('shows the branch with a branch icon before the first message', () => {
    const html = renderToStaticMarkup(
      <TooltipProvider><BranchSelector control={control()} t={t} /></TooltipProvider>);
    expect(html).toContain('data-branch-pill');
    expect(html).toContain('aria-label="Branch: main"');
    expect(html).toContain('>main<');
    expect(html).not.toContain('disabled');
    // A menu trigger like the "+" and model controls, not a dialog;
    // the panel stays closed until the pill is clicked.
    expect(html).toContain('aria-haspopup="menu"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain('data-where-to-work');
    expect(html).not.toContain('data-branch-picker');
  });

  it('locks after the first message as a read-only identifier', () => {
    const html = renderToStaticMarkup(
      <TooltipProvider><BranchSelector
        control={control({
          label: 'ocean/session-abc',
          onSelectBranch: undefined,
          onWorktreeChange: undefined,
        })}
        t={t} /></TooltipProvider>);
    expect(html).toContain('data-branch-pill');
    expect(html).toContain('ocean/session-abc');
    expect(html).toContain('disabled');
    expect(html).toContain('data-state="closed"');
  });

  it('detached HEAD with no pick still renders a truthful pill', () => {
    const html = renderToStaticMarkup(
      <TooltipProvider><BranchSelector
        control={control({ label: undefined, selectedBranch: undefined })}
        t={t} /></TooltipProvider>);
    expect(html).toContain('detached HEAD');
  });
});

describe('WhereToWorkPanel', () => {
  it('Branch row is a hover submenu trigger, not a panel swap', () => {
    const onSubOpenChange = vi.fn();
    const panel = WhereToWorkPanel({
      control: control(),
      label: 'main',
      subOpen: true,
      onSubOpenChange,
      query: '',
      onQueryChange: () => undefined,
      onSelectBranch: () => undefined,
      autoFocusSearch: false,
      branchRowRef: React.createRef<HTMLDivElement>(),
      searchInputRef: React.createRef<HTMLInputElement>(),
      onBranchRowKeyDown: () => undefined,
      onBranchRowClick: () => undefined,
      t,
    });
    const rows = React.Children.toArray(panel.props.children) as
      React.ReactElement<any>[];
    // Header, New worktree switch, Branch submenu: the branch
    // list expands beside this menu instead of replacing it, the
    // same DropdownMenuSub the "+" and model menus use (hover
    // expands after Radix's delay, moving away collapses).
    const sub = rows.find(row => row.type === DropdownMenuSub);
    expect(sub).toBeTruthy();
    expect(sub?.props.open).toBe(true);
    expect(sub?.props.onOpenChange).toBe(onSubOpenChange);

    const subChildren = React.Children.toArray(sub?.props.children) as
      React.ReactElement<any>[];
    const trigger = subChildren.find(
      row => row.type === DropdownMenuSubTrigger);
    expect(trigger?.props['data-branch-row']).toBe(true);
    expect(trigger?.props['aria-label']).toBe('Branch: main');
    expect(trigger?.props.className).toContain('data-[state=open]:bg-muted');

    const portal = subChildren.find(row => row.type !== DropdownMenuSubTrigger);
    const subContent = portal?.props.children as React.ReactElement<any>;
    expect(subContent.type).toBe(DropdownMenuSubContent);
    expect(subContent.props.children.type).toBe(BranchListPanel);
  });

  it('New worktree switch toggles without closing the menu', () => {
    const onWorktreeChange = vi.fn();
    const panel = wherePanel({ worktreeEnabled: true, onWorktreeChange });
    const rows = React.Children.toArray(panel.props.children) as
      React.ReactElement<any>[];
    const switchRow = rows.find(row => row.type === DropdownMenuItem);
    expect(switchRow?.props['data-new-worktree-row']).toBe(true);
    expect(switchRow?.props.role).toBe('switch');
    expect(switchRow?.props['aria-checked']).toBe(true);
    const event = { preventDefault: vi.fn() };
    switchRow?.props.onSelect(event);
    // preventDefault keeps "Where to work" up while toggling.
    expect(event.preventDefault).toHaveBeenCalled();
    expect(onWorktreeChange).toHaveBeenCalledWith(false);
  });
});

describe('WhereToWorkPanel switch refusal', () => {
  it('shows the refusal in the menu and keeps the checked branch', () => {
    const panel = wherePanel({
      error: 'Cannot switch to branch feat/memory-sensitive-switch: '
        + 'the workspace has uncommitted or untracked changes.',
    });
    const rows = React.Children.toArray(panel.props.children) as
      React.ReactElement<any>[];
    const alert = rows.find(row => row.props?.['data-branch-error']);
    expect(alert).toBeTruthy();
    expect(alert?.props.role).toBe('alert');
    expect(alert?.props.children).toContain('uncommitted or untracked');
    // No error row when the switch succeeded.
    const clean = React.Children.toArray(
      wherePanel().props.children) as React.ReactElement<any>[];
    expect(clean.some(row => row.props?.['data-branch-error'])).toBe(false);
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

  it('search keys stay in the picker; Escape/Tab keep menu behavior', () => {
    const panel = BranchListPanel({
      control: control(), query: '',
      onQueryChange: () => undefined, onSelect: () => undefined, t,
    });
    const onKeyDown = panel.props.onKeyDown as
      (event: { key: string; stopPropagation: () => void }) => void;
    // Typing and caret keys must not reach the Radix menu's
    // typeahead / ArrowLeft-submenu-close.
    for (const key of ['f', 'ArrowLeft', 'ArrowDown', 'Enter', ' ']) {
      const event = { key, stopPropagation: vi.fn() };
      onKeyDown(event);
      expect(event.stopPropagation).toHaveBeenCalled();
    }
    for (const key of ['Escape', 'Tab']) {
      const event = { key, stopPropagation: vi.fn() };
      onKeyDown(event);
      expect(event.stopPropagation).not.toHaveBeenCalled();
    }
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
