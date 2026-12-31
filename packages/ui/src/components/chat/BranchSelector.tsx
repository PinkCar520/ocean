'use client';

import { contextTriggerClass } from './contextTriggerStyles';

import React, { useRef, useState } from 'react';
import { Check, GitBranch, Lock, Split } from 'lucide-react';
import { Command } from 'cmdk';
import { cn } from '../../lib/utils';
import { filterBranches } from '../../lib/local-session';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuPortal,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '../ui/dropdown-menu';
import { Tooltip, TooltipContent, TooltipTrigger } from '../ui/tooltip';
import { CHAT_OVERLAY_ROW, OVERLAY_MENU_ROW } from '../ui/overlay-styles';

/**
 * Branch control for the context bar (design shape): a branch pill
 * beside the folder pill showing the branch the session is based
 * on. Before the first message it opens "Where to work" — the New
 * worktree switch (moved out of the environment menu) and the
 * Branch row. The Branch row is a hover submenu, the same Radix
 * DropdownMenuSub the "+" menu and the model menu use: hovering it
 * expands the searchable branch list beside the main menu (main
 * menu stays up), moving to another row collapses it, and click /
 * ArrowRight / Enter open it as the keyboard-and-touch fallback.
 * After the first message the pick locks and the pill is a
 * read-only identifier, like the environment chip. The caller only
 * passes it for a local session bound to a host-verified git
 * repository; cloud and non-git folders render no pill.
 */
export interface BranchControl {
  /** Pill label; undefined only on a detached HEAD with no pick. */
  label?: string;
  branches: string[];
  selectedBranch?: string;
  worktreeEnabled: boolean;
  /** Immediate-switch refusal, shown in the menu; the pill and
   * check stay on the branch that is actually checked out. */
  error?: string;
  /** Present only before the first message locks the pick. */
  onSelectBranch?: (branch: string) => void;
  onWorktreeChange?: (enabled: boolean) => void;
}

/**
 * "Where to work" menu contents: New worktree switch + Branch
 * submenu row. Rendered inside the BranchSelector DropdownMenu;
 * the branch list lives in the submenu, not a replacement panel.
 */
export function WhereToWorkPanel({ control, label, subOpen, onSubOpenChange,
  query, onQueryChange, onSelectBranch, autoFocusSearch,
  branchRowRef, searchInputRef, onBranchRowKeyDown, onBranchRowClick, t }: {
  control: BranchControl;
  label: string;
  subOpen: boolean;
  onSubOpenChange: (open: boolean) => void;
  query: string;
  onQueryChange: (query: string) => void;
  onSelectBranch: (branch: string) => void;
  autoFocusSearch: boolean;
  branchRowRef: React.RefObject<HTMLDivElement | null>;
  searchInputRef: React.RefObject<HTMLInputElement | null>;
  onBranchRowKeyDown: (event: React.KeyboardEvent) => void;
  onBranchRowClick: () => void;
  t: (key: string) => string;
}) {
  return (
    <>
      <div className="px-2.5 pb-1 pt-1.5 text-sm text-muted-foreground">
        {t('chat.local.where_to_work')}
      </div>
      <DropdownMenuItem data-new-worktree-row
        // Moving onto this row collapses the branch submenu even
        // when search focus sits inside it (Electron keeps the
        // Radix sub open on focus alone); main menu stays up.
        onPointerMove={() => { if (subOpen) onSubOpenChange(false); }}
        role="switch" aria-checked={control.worktreeEnabled}
        aria-label={t('chat.local.new_worktree')}
        onSelect={(event) => {
          // Toggling the switch keeps the menu up, like a switch
          // row should; selecting a branch is what closes a layer.
          event.preventDefault();
          control.onWorktreeChange?.(!control.worktreeEnabled);
        }}
        className="cursor-pointer text-foreground">
        <Split className="h-4 w-4 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate">
          {t('chat.local.new_worktree')}
        </span>
        <span aria-hidden
          className={cn(
            'relative h-5 w-9 shrink-0 rounded-full transition-colors',
            control.worktreeEnabled
              ? 'bg-primary' : 'bg-muted-foreground/30',
          )}>
          <span className={cn(
            'absolute top-0.5 h-4 w-4 rounded-full bg-background transition-all',
            control.worktreeEnabled ? 'left-[18px]' : 'left-0.5',
          )} />
        </span>
      </DropdownMenuItem>
      <DropdownMenuSub open={subOpen} onOpenChange={onSubOpenChange}>
        <DropdownMenuSubTrigger ref={branchRowRef} data-branch-row
          aria-label={`${t('chat.local.branch')}: ${label}`}
          onKeyDown={onBranchRowKeyDown}
          onClick={onBranchRowClick}
          className="cursor-pointer text-foreground data-[state=open]:bg-muted [&>svg:last-child]:ml-0">
          <GitBranch className="h-4 w-4 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1 truncate">
            {t('chat.local.branch')}
          </span>
          <span className="ml-auto max-w-32 truncate text-muted-foreground">
            {label}
          </span>
        </DropdownMenuSubTrigger>
        <DropdownMenuPortal>
          <DropdownMenuSubContent
            aria-label={t('chat.local.branch')}
            className="w-80 max-w-[calc(100vw_-_2rem)] overflow-hidden p-0">
            <BranchListPanel control={control} query={query}
              onQueryChange={onQueryChange} onSelect={onSelectBranch}
              autoFocusSearch={autoFocusSearch}
              searchInputRef={searchInputRef} t={t} />
          </DropdownMenuSubContent>
        </DropdownMenuPortal>
      </DropdownMenuSub>
      {control.error && (
        <div role="alert" data-branch-error
          className="mx-1 mb-1 mt-1 rounded-md border border-status-warning/40 bg-status-warning/10 px-2.5 py-2 text-sm text-status-warning">
          {control.error}
        </div>
      )}
    </>
  );
}

/** Branch picker submenu contents: search box on top, check on
 * the picked branch, hover/keyboard highlight on the active row. */
export function BranchListPanel({ control, query, onQueryChange, onSelect,
  autoFocusSearch = false, searchInputRef, t }: {
  control: BranchControl;
  query: string;
  onQueryChange: (query: string) => void;
  onSelect: (branch: string) => void;
  autoFocusSearch?: boolean;
  searchInputRef?: React.RefObject<HTMLInputElement | null>;
  t: (key: string) => string;
}) {
  const visibleBranches = filterBranches(control.branches, query);
  return (
    <div data-branch-picker
      onKeyDown={(event) => {
        // cmdk (inside this wrapper) already handled the key for
        // the search box and list. Keep it from reaching the
        // Radix menu, whose typeahead and ArrowLeft-submenu-close
        // would fight typing and caret movement. Escape and Tab
        // keep the menu's own behavior: Escape closes the whole menu,
        // Tab stays trapped, same as the "+" and model menus.
        if (event.key !== 'Escape' && event.key !== 'Tab') {
          event.stopPropagation();
        }
      }}>
      <Command label={t('chat.local.search_branches')} shouldFilter={false}>
        <div className="border-b border-border px-3">
          <Command.Input
            ref={searchInputRef}
            autoFocus={autoFocusSearch}
            value={query}
            onValueChange={onQueryChange}
            data-branch-search
            placeholder={t('chat.local.search_branches')}
            className="h-11 w-full bg-transparent text-sm outline-none placeholder:text-muted-foreground"
          />
        </div>
        <Command.List className="max-h-80 overflow-y-auto p-1.5">
          <Command.Empty className="px-3 py-4 text-center text-sm text-muted-foreground">
            {t('chat.local.branch_search_empty')}
          </Command.Empty>
          {visibleBranches.map((branch) => (
            <Command.Item
              key={branch}
              value={branch}
              data-branch-option={branch}
              onSelect={() => onSelect(branch)}
              className={cn(
                CHAT_OVERLAY_ROW, OVERLAY_MENU_ROW,
                'flex cursor-pointer items-center text-foreground aria-selected:bg-muted',
              )}>
              <span className="flex h-4 w-4 shrink-0 items-center justify-center">
                {control.selectedBranch === branch && (
                  <Check className="h-4 w-4 text-foreground" />
                )}
              </span>
              <span className="min-w-0 flex-1 truncate">{branch}</span>
            </Command.Item>
          ))}
        </Command.List>
      </Command>
    </div>
  );
}

export function BranchSelector({ control, t }: {
  control: BranchControl;
  t: (key: string) => string;
}) {
  const [open, setOpen] = useState(false);
  const [subOpen, setSubOpen] = useState(false);
  const [query, setQuery] = useState('');
  const branchRowRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  // How the submenu was opened decides search focus: click and
  // keyboard opens land in the search box (the old click-through
  // behavior); a hover open must not steal focus from wherever
  // the user is, matching the "+" and model submenus.
  const openCauseRef = useRef<'click' | 'keyboard' | null>(null);
  const editable = Boolean(control.onSelectBranch);
  const label = control.label ?? t('chat.local.branch_detached');

  const handleSubOpenChange = (next: boolean) => {
    setSubOpen(next);
    if (!next) {
      setQuery('');
      openCauseRef.current = null;
    }
  };

  const focusSearch = () => {
    requestAnimationFrame(() => searchInputRef.current?.focus());
  };

  if (!editable) {
    return (
      <Tooltip delayDuration={250}>
        <TooltipTrigger asChild>
          <span data-context-item="branch" className="inline-flex">
            <button type="button" disabled data-branch-pill
              aria-label={`${t('chat.local.branch')}: ${label}`}
              className="flex h-7 min-w-0 shrink cursor-default items-center gap-1 rounded-full bg-muted px-2 font-medium text-foreground">
              <GitBranch className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
              <span data-context-label="branch" className="max-w-60 truncate">{label}</span>
              <Lock className="h-3 w-3 shrink-0 text-muted-foreground" />
            </button>
          </span>
        </TooltipTrigger>
        <TooltipContent side="top" variant="inverse">
          {label}
        </TooltipContent>
      </Tooltip>
    );
  }

  return (
    <DropdownMenu open={open} onOpenChange={(next) => {
      setOpen(next);
      if (!next) handleSubOpenChange(false);
    }}>
      <Tooltip delayDuration={250}>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <button type="button" data-branch-pill data-context-item="branch"
              aria-label={`${t('chat.local.branch')}: ${label}`}
              className={cn(contextTriggerClass, 'min-w-0 text-foreground')}>
              <GitBranch className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
              <span data-context-label="branch" className="max-w-60 truncate">{label}</span>
            </button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side="top" variant="inverse">
          {label}
        </TooltipContent>
      </Tooltip>
      <DropdownMenuContent align="start" side="top"
        data-where-to-work
        aria-label={t('chat.local.where_to_work')}
        className="mb-2 w-72 max-w-[calc(100vw_-_2rem)] p-1.5">
        <WhereToWorkPanel control={control} label={label}
          subOpen={subOpen} onSubOpenChange={handleSubOpenChange}
          query={query} onQueryChange={setQuery}
          onSelectBranch={(branch) => {
            control.onSelectBranch?.(branch);
            // Picking collapses the submenu only; "Where to
            // work" stays up so the worktree switch is still
            // reachable, as with the old panel swap.
            handleSubOpenChange(false);
            branchRowRef.current?.focus();
          }}
          autoFocusSearch={openCauseRef.current !== null}
          branchRowRef={branchRowRef}
          searchInputRef={searchInputRef}
          onBranchRowKeyDown={(event) => {
            if (event.key !== 'ArrowRight' && event.key !== 'Enter'
              && event.key !== ' ') return;
            openCauseRef.current = 'keyboard';
            // Radix focuses the submenu container on a keyboard
            // open; land in the search box instead.
            focusSearch();
          }}
          onBranchRowClick={() => {
            // A click opens the picker (or commits to the
            // hover-opened one); either way focus the search box,
            // as the old click-through panel did.
            if (!subOpen) openCauseRef.current = 'click';
            focusSearch();
          }}
          t={t} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
