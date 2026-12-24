'use client';

import React from 'react';
import { Check, ChevronDown, Cloud, Laptop, Lock } from 'lucide-react';
import { cn } from '../../lib/utils';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '../ui/dropdown-menu';

export type ExecutionEnvironment = 'cloud' | 'local';

const ENVIRONMENTS = ['cloud', 'local'] as const;

/**
 * Environment selector (#12): where the session runs, kept separate
 * from the folder (workspace) beside it. A single selector like the
 * permission/model controls beside it: the trigger shows the current
 * environment and opens a menu to pick cloud/local, switchable only
 * before the first message (onChange present); afterwards a single
 * locked chip explains why. This is a selector, not a session
 * label/badge.
 */
export function EnvironmentSelector({ environment, onChange, t }: {
  environment: ExecutionEnvironment;
  onChange?: (env: ExecutionEnvironment) => void;
  t: (key: string) => string;
}) {
  const CurrentIcon = environment === 'cloud' ? Cloud : Laptop;
  const currentLabel = t(`chat.local.environment.${environment}`);

  if (!onChange) {
    return (
      <button type="button" disabled
        aria-label={`${t('chat.local.environment.label')}: ${currentLabel}`}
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
        <button type="button"
          aria-label={`${t('chat.local.environment.label')}: ${currentLabel}`}
          title={t(`chat.local.environment.${environment}_desc`)}
          className={cn(
            'flex h-7 shrink-0 items-center gap-1 rounded-full px-2 font-medium transition-colors',
            'bg-muted text-foreground hover:bg-muted/80',
          )}>
          <CurrentIcon className="h-3.5 w-3.5" />
          {currentLabel}
          <ChevronDown className="h-3 w-3 shrink-0 text-muted-foreground" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" side="top" className="mb-2 w-60 p-1.5">
        {ENVIRONMENTS.map((env) => {
          const EnvIcon = env === 'cloud' ? Cloud : Laptop;
          const active = environment === env;
          return (
            <DropdownMenuItem key={env}
              className="min-h-0 items-start gap-2 px-3 py-1.5 hover:bg-muted focus:bg-muted"
              onSelect={() => onChange(env)}>
              <EnvIcon className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1">
                <span className={cn('block', active && 'font-medium')}>
                  {t(`chat.local.environment.${env}`)}
                </span>
                <span className="block text-[11px] leading-snug text-muted-foreground">
                  {t(`chat.local.environment.${env}_desc`)}
                </span>
              </span>
              {active && <Check className="mt-0.5 h-4 w-4 shrink-0 text-primary" />}
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
