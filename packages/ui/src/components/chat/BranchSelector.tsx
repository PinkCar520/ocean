'use client';

import { contextTriggerClass } from './contextTriggerStyles';

import React, { useEffect, useRef, useState } from 'react';
import { Check, ChevronRight, GitBranch, Lock, Split } from 'lucide-react';
import { Command } from 'cmdk';
import { cn } from '../../lib/utils';
import { filterBranches } from '../../lib/local-session';
import { PopoverSurface } from '../ui/popover';
import { CHAT_OVERLAY_ROW, OVERLAY_MENU_ROW } from '../ui/overlay-styles';

/**
 * Branch control for the context bar (design shape): a branch pill
 * beside the folder pill showing the branch the session is based
 * on. Before the first message it opens "Where to work" — the New
 * worktree switch (moved out of the environment menu) and the
 * Branch row — and the Branch row opens the searchable branch
 * list. After the first message the pick locks and the pill is a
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
  /** Present only before the first message locks the pick. */
  onSelectBranch?: (branch: string) => void;
  onWorktreeChange?: (enabled: boolean) => void;
}


/** "Where to work" panel: New worktree switch + Branch row. */
export function WhereToWorkPanel({ control, label, onOpenBranches, t }: {
  control: BranchControl;
  label: string;
  onOpenBranches: () => void;
  t: (key: string) => string;
}) {
  return (
    <PopoverSurface data-where-to-work role="dialog"
      aria-label={t('chat.local.where_to_work')}
      className="absolute bottom-full left-0 z-50 mb-2 w-72 max-w-[calc(100vw_-_2rem)] p-1.5">
      <div className="px-2.5 pb-1 pt-1.5 text-sm text-muted-foreground">
        {t('chat.local.where_to_work')}
      </div>
      <button type="button" data-new-worktree-row
        role="switch" aria-checked={control.worktreeEnabled}
        aria-label={t('chat.local.new_worktree')}
        onClick={() => control.onWorktreeChange?.(!control.worktreeEnabled)}
        className={cn(
          CHAT_OVERLAY_ROW, OVERLAY_MENU_ROW,
          'flex w-full items-center text-left text-foreground',
        )}>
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
      </button>
      <button type="button" data-branch-row
        aria-label={`${t('chat.local.branch')}: ${label}`}
        onClick={onOpenBranches}
        className={cn(
          CHAT_OVERLAY_ROW, OVERLAY_MENU_ROW,
          'flex w-full items-center text-left text-foreground',
        )}>
        <GitBranch className="h-4 w-4 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate">
          {t('chat.local.branch')}
        </span>
        <span className="max-w-32 truncate text-muted-foreground">
          {label}
        </span>
        <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
      </button>
    </PopoverSurface>
  );
}

/** Branch picker: search box on top, check on the picked branch,
 * hover/keyboard highlight on the active row. */
export function BranchListPanel({ control, query, onQueryChange, onSelect, t }: {
  control: BranchControl;
  query: string;
  onQueryChange: (query: string) => void;
  onSelect: (branch: string) => void;
  t: (key: string) => string;
}) {
  const visibleBranches = filterBranches(control.branches, query);
  return (
    <PopoverSurface data-branch-picker role="dialog"
      aria-label={t('chat.local.branch')}
      className="absolute bottom-full left-0 z-50 mb-2 w-80 max-w-[calc(100vw_-_2rem)] overflow-hidden">
      <Command label={t('chat.local.search_branches')} shouldFilter={false}>
        <div className="border-b border-border px-3">
          <Command.Input
            autoFocus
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
    </PopoverSurface>
  );
}

export function BranchSelector({ control, t }: {
  control: BranchControl;
  t: (key: string) => string;
}) {
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<'where' | 'branches'>('where');
  const [query, setQuery] = useState('');
  const rootRef = useRef<HTMLSpanElement>(null);
  const editable = Boolean(control.onSelectBranch);
  const label = control.label ?? t('chat.local.branch_detached');

  const close = () => {
    setOpen(false);
    setView('where');
    setQuery('');
  };

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) close();
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [open ]);

  if (!editable) {
    return (
      <button type="button" disabled data-branch-pill
        aria-label={`${t('chat.local.branch')}: ${label}`}
        title={t('chat.local.branch_locked')}
        className="flex h-7 min-w-0 shrink cursor-default items-center gap-1 rounded-full bg-muted px-2 font-medium text-foreground">
        <GitBranch className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
        <span className="max-w-40 truncate">{label}</span>
        <Lock className="h-3 w-3 shrink-0 text-muted-foreground" />
      </button>
    );
  }

  return (
    <span ref={rootRef} className="relative inline-flex min-w-0"
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || !open) return;
        event.preventDefault();
        if (view === 'branches') {
          setView('where');
          setQuery('');
        } else {
          close();
        }
      }}>
      <button type="button" data-branch-pill
        aria-label={`${t('chat.local.branch')}: ${label}`}
        aria-haspopup="dialog" aria-expanded={open}
        title={`${t('chat.local.branch')}: ${label}`}
        onClick={() => (open ? close() : setOpen(true))}
        className={cn(contextTriggerClass, 'min-w-0 text-foreground')}>
        <GitBranch className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
        <span className="max-w-40 truncate">{label}</span>
      </button>
      {open && view === 'where' && (
        <WhereToWorkPanel control={control} label={label}
          onOpenBranches={() => setView('branches')} t={t} />
      )}
      {open && view === 'branches' && (
        <BranchListPanel control={control} query={query}
          onQueryChange={setQuery}
          onSelect={(branch) => {
            control.onSelectBranch?.(branch);
            setView('where');
            setQuery('');
          }} t={t} />
      )}
    </span>
  );
}
