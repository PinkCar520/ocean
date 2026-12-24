'use client';

import React from 'react';
import { Check, Cloud, Laptop } from 'lucide-react';
import { cn } from '../../lib/utils';
import {
  DropdownMenuItem,
  DropdownMenuPortal,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from '../ui/dropdown-menu';

export type ExecutionEnvironment = 'cloud' | 'local';

/**
 * One selectable environment. Web and Desktop share this menu; only
 * the option list differs: Desktop lists cloud + this machine, Web
 * lists cloud + the user's registered hosts (machine name, greyed
 * when offline), or cloud alone with a connect-Desktop hint when no
 * host is registered.
 */
export interface EnvironmentOption {
  environment: ExecutionEnvironment;
  /** Machine name for a local host option; falls back to "本地". */
  hostName?: string;
  /** Local host reachability; offline options are greyed out. */
  online?: boolean;
  /** Listed but not selectable here (offline, or local execution
   * only starts from Desktop); desc explains why. */
  disabled?: boolean;
}

/**
 * Environment entry (#12, deviation 1+2): not resident in the bottom
 * context bar. Like Anthropic's "Work in" picker it lives in the
 * new-session composer menu — the default is cloud and sending needs
 * no choice; open this only to run locally / on a specific machine.
 * Environment is where the session runs, kept separate from the
 * folder (workspace) and from attachments, which upload the same way
 * in either environment. Rendered only before the first message;
 * afterwards the environment is locked and shown nowhere resident.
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
  const list: EnvironmentOption[] = options
    ?? [{ environment: 'cloud' }, { environment: 'local' }];
  const current = list.find((option) => option.environment === environment)
    ?? { environment };
  const currentLabel = current.hostName
    ?? t(`chat.local.environment.${environment}`);

  const optionDesc = (option: EnvironmentOption) => {
    if (option.environment === 'local' && option.online === false) {
      return t('chat.local.environment.host_offline');
    }
    if (option.environment === 'local' && option.disabled) {
      return t('chat.local.environment.host_desktop_only');
    }
    return t(`chat.local.environment.${option.environment}_desc`);
  };

  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger
        aria-label={`${t('chat.local.environment.label')}: ${currentLabel}`}
        className="flex items-center gap-3 px-2.5 py-1.5 cursor-pointer mb-0.5 data-[state=open]:bg-muted">
        <EnvironmentMenuEntry environment={environment} options={list} t={t} />
      </DropdownMenuSubTrigger>
      <DropdownMenuPortal>
        <DropdownMenuSubContent className="w-60 p-1.5">
          {list.map((option, index) => {
            const OptionIcon = option.environment === 'cloud' ? Cloud : Laptop;
            const active = environment === option.environment
              && (option.environment === 'cloud'
                || list.filter((o) => o.environment === 'local').length === 1
                || option.hostName === current.hostName);
            const disabled = option.disabled || option.online === false;
            return (
              <DropdownMenuItem key={`${option.environment}-${option.hostName ?? index}`}
                disabled={disabled}
                className={cn(
                  'min-h-0 items-start gap-2 px-3 py-1.5 hover:bg-muted focus:bg-muted',
                  disabled && 'opacity-50',
                )}
                onSelect={() => onChange(option.environment)}>
                <OptionIcon className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1">
                  <span className={cn('block truncate', active && 'font-medium')}>
                    {option.hostName
                      ?? t(`chat.local.environment.${option.environment}`)}
                  </span>
                  <span className="block text-[11px] leading-snug text-muted-foreground">
                    {optionDesc(option)}
                  </span>
                </span>
                {active && <Check className="mt-0.5 h-4 w-4 shrink-0 text-primary" />}
              </DropdownMenuItem>
            );
          })}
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
