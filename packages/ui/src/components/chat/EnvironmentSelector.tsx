'use client';

import { contextTriggerClass } from './contextTriggerStyles';

import React from 'react';
import { Check, ChevronDown, Cloud, Laptop, Lock } from 'lucide-react';
import { cn } from '../../lib/utils';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuPortal,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '../ui/dropdown-menu';

export type ExecutionEnvironment = 'cloud' | 'local';

/**
 * One selectable environment. Web and Desktop share the option list
 * shape; only the list and the surface differ: Desktop lists cloud +
 * this machine in a resident context-bar selector, Web lists cloud +
 * the user's registered hosts (machine name, greyed when offline) in
 * the "+" menu, or cloud alone with a connect-Desktop hint when no
 * host is registered.
 */
export interface EnvironmentOption {
  environment: ExecutionEnvironment;
  /** Machine name for a local host option; falls back to "本地". */
  hostName?: string;
  /** Local host reachability; offline options are greyed out. */
  online?: boolean;
  /** Listed but not selectable here (offline, or local execution
   * only starts from Desktop); shown greyed out. */
  disabled?: boolean;
}

const DEFAULT_OPTIONS: EnvironmentOption[] = [
  { environment: 'cloud' },
  { environment: 'local' },
];

/** Shared option rows for the Desktop selector and the Web submenu. */
function EnvironmentOptionItems({ environment, options, onChange, t }: {
  environment: ExecutionEnvironment;
  options: EnvironmentOption[];
  onChange: (env: ExecutionEnvironment) => void;
  t: (key: string) => string;
}) {
  const current = options.find((option) => option.environment === environment)
    ?? { environment };
  return (
    <>
      {options.map((option, index) => {
        const OptionIcon = option.environment === 'cloud' ? Cloud : Laptop;
        const active = environment === option.environment
          && (option.environment === 'cloud'
            || options.filter((o) => o.environment === 'local').length === 1
            || option.hostName === current.hostName);
        const disabled = option.disabled || option.online === false;
        return (
          <DropdownMenuItem key={`${option.environment}-${option.hostName ?? index}`}
            disabled={disabled}
            className={cn(
              'min-h-0 items-center gap-2 px-3 py-1.5 hover:bg-context-hover focus:bg-context-hover dark:hover:bg-muted dark:focus:bg-muted',
              disabled && 'opacity-50',
            )}
            onSelect={() => onChange(option.environment)}>
            <OptionIcon className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
            <span className={cn('min-w-0 flex-1 truncate', active && 'font-medium')}>
              {option.hostName
                ?? t(`chat.local.environment.${option.environment}`)}
            </span>
            {active && <Check className="h-4 w-4 shrink-0 text-primary" />}
          </DropdownMenuItem>
        );
      })}
    </>
  );
}

/**
 * Worktree switch row at the bottom of the environment menu
 * (Anthropic shape): one word, a switch, nothing resident in the
 * context bar. The caller only passes it for a local draft bound to
 * a host-verified git repository before the first message; cloud
 * menus never carry the row. Selecting toggles in place and keeps
 * the menu open so the state change is visible.
 */
export function WorktreeMenuItem({ enabled, onChange, t }: {
  enabled: boolean;
  onChange: (enabled: boolean) => void;
  t: (key: string) => string;
}) {
  return (
    <DropdownMenuItem
      data-worktree-menu-item
      className="min-h-0 items-center gap-2 px-3 py-1.5 hover:bg-muted focus:bg-muted"
      onSelect={(event) => {
        event.preventDefault();
        onChange(!enabled);
      }}>
      <span className="min-w-0 flex-1 truncate">
        {t('chat.local.worktree')}
      </span>
      <span role="switch" aria-checked={enabled}
        aria-label={t('chat.local.worktree')}
        className={cn(
          'relative h-4 w-7 shrink-0 rounded-full transition-colors',
          enabled ? 'bg-primary' : 'bg-muted-foreground/30',
        )}>
        <span className={cn(
          'absolute top-0.5 h-3 w-3 rounded-full bg-background transition-all',
          enabled ? 'left-3.5' : 'left-0.5',
        )} />
      </span>
    </DropdownMenuItem>
  );
}

/**
 * Desktop environment selector (#12): resident single selector at the
 * head of the bottom context bar (environment -> folder -> permission
 * -> model), like the permission/model controls beside it. The
 * trigger shows the current environment (cloud / this machine) and
 * opens a menu to pick; switchable only before the first message
 * (onChange present), afterwards a single locked chip explains why.
 * Environment is where the session runs, kept separate from the
 * folder (workspace) and from attachments, which upload the same way
 * in either environment. This is a selector, not a session label.
 * Web does not render this; it keeps the "+" menu entry below.
 */
export function EnvironmentSelector({ environment, options, onChange, worktree, t }: {
  environment: ExecutionEnvironment;
  options?: EnvironmentOption[];
  onChange?: (env: ExecutionEnvironment) => void;
  /** Worktree switch at the menu bottom; present only for a local
   * draft bound to a git repository (caller-gated, re-gated here on
   * the local environment so cloud menus never show it). */
  worktree?: { enabled: boolean; onChange: (enabled: boolean) => void };
  t: (key: string) => string;
}) {
  const CurrentIcon = environment === 'cloud' ? Cloud : Laptop;
  const currentLabel = t(`chat.local.environment.${environment}`);
  const ariaLabel = `${t('chat.local.environment.label')}: ${currentLabel}`;

  if (!onChange) {
    return (
      <button type="button" disabled data-environment-selector
        aria-label={ariaLabel}
        title={t('chat.local.environment.locked')}
        className="flex h-7 shrink-0 cursor-default items-center gap-1 rounded-full bg-muted px-2 font-medium text-foreground">
        <CurrentIcon className="h-3.5 w-3.5" />
        {currentLabel}
        <Lock className="h-3 w-3 text-muted-foreground" />
      </button>
    );
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" data-environment-selector
          aria-label={ariaLabel}
          title={t(`chat.local.environment.${environment}_desc`)}
          className={cn(contextTriggerClass, "text-foreground")}>
          <CurrentIcon className="h-3.5 w-3.5" />
          {currentLabel}
          <ChevronDown className="h-3 w-3 shrink-0 text-muted-foreground" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" side="top" className="mb-2 w-60 p-1.5">
        <EnvironmentOptionItems environment={environment}
          options={options ?? DEFAULT_OPTIONS}
          onChange={onChange} t={t} />
        {worktree && environment === 'local' && (
          <>
            <DropdownMenuSeparator className="bg-border/40" />
            <WorktreeMenuItem enabled={worktree.enabled}
              onChange={worktree.onChange} t={t} />
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * Web environment entry (#12): not resident in the bottom context
 * bar. Like Anthropic's "Work in" picker it lives in the
 * new-session "+" composer menu — the default is cloud and sending
 * needs no choice; open this only to check local / a specific
 * machine. Rendered only before the first message; afterwards the
 * environment is locked and shown nowhere resident on Web.
 */
/** The menu entry row: label plus current environment on the right. */
export function EnvironmentMenuEntry({ environment, options, t }: {
  environment: ExecutionEnvironment;
  options?: EnvironmentOption[];
  t: (key: string) => string;
}) {
  const current = options?.find((option) => option.environment === environment);
  const currentLabel = current?.hostName
    ?? t(`chat.local.environment.${environment}`);
  return (
    <>
      <Laptop className="w-4 h-4 text-muted-foreground shrink-0" />
      <span className="text-sm font-medium text-foreground flex-1">
        {t('chat.local.environment.label')}
      </span>
      <span className="text-xs text-muted-foreground truncate max-w-[96px]">
        {currentLabel}
      </span>
    </>
  );
}

export function EnvironmentMenuSubmenu({ environment, options, connectHint, onChange, t }: {
  environment: ExecutionEnvironment;
  options?: EnvironmentOption[];
  /** No local host available: show how to get one instead of a
   * fake locked local option. */
  connectHint?: boolean;
  onChange: (env: ExecutionEnvironment) => void;
  t: (key: string) => string;
}) {
  const list: EnvironmentOption[] = options ?? DEFAULT_OPTIONS;
  const current = list.find((option) => option.environment === environment)
    ?? { environment };
  const currentLabel = current.hostName
    ?? t(`chat.local.environment.${environment}`);

  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger
        aria-label={`${t('chat.local.environment.label')}: ${currentLabel}`}
        className="flex items-center gap-3 px-2.5 py-1.5 cursor-pointer mb-0.5 data-[state=open]:bg-muted">
        <EnvironmentMenuEntry environment={environment} options={list} t={t} />
      </DropdownMenuSubTrigger>
      <DropdownMenuPortal>
        <DropdownMenuSubContent className="w-60 p-1.5">
          <EnvironmentOptionItems environment={environment}
            options={list} onChange={onChange} t={t} />
          {connectHint && (
            <>
              <DropdownMenuSeparator className="bg-border/40" />
              <DropdownMenuItem disabled
                className="min-h-0 items-start gap-2 px-3 py-1.5 opacity-70">
                <Laptop className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1">
                  <span className="block">
                    {t('chat.local.environment.connect_desktop')}
                  </span>
                  <span className="block text-[11px] leading-snug text-muted-foreground">
                    {t('chat.local.environment.connect_desktop_desc')}
                  </span>
                </span>
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuSubContent>
      </DropdownMenuPortal>
    </DropdownMenuSub>
  );
}
