'use client';

import React from 'react';
import { Cloud, Laptop, Lock } from 'lucide-react';
import { cn } from '../../lib/utils';

export type ExecutionEnvironment = 'cloud' | 'local';

/**
 * Environment selector (#12): where the session runs, kept separate
 * from the folder (workspace) beside it. Switchable only before the
 * first message (onChange present); afterwards a single locked chip
 * explains why. This is a selector, not a session label/badge.
 */
export function EnvironmentSelector({ environment, onChange, t }: {
  environment: ExecutionEnvironment;
  onChange?: (env: ExecutionEnvironment) => void;
  t: (key: string) => string;
}) {
  return (
    <div role="group" aria-label={t('chat.local.environment.label')}
      className="flex shrink-0 items-center gap-0.5">
      {(['cloud', 'local'] as const).map((env) => {
        const EnvIcon = env === 'cloud' ? Cloud : Laptop;
        const active = environment === env;
        if (!onChange && !active) return null;
        return (
          <button key={env} type="button"
            aria-pressed={active}
            disabled={!onChange}
            onClick={() => onChange?.(env)}
            title={onChange
              ? t(`chat.local.environment.${env}_desc`)
              : t('chat.local.environment.locked')}
            className={cn(
              'flex h-7 items-center gap-1 rounded-full px-2 font-medium transition-colors',
              active
                ? 'bg-muted text-foreground'
                : 'text-muted-foreground hover:bg-muted hover:text-foreground',
              !onChange && 'cursor-default',
            )}>
            <EnvIcon className="h-3.5 w-3.5" />
            {t(`chat.local.environment.${env}`)}
            {!onChange && <Lock className="h-3 w-3 text-muted-foreground" />}
          </button>
        );
      })}
    </div>
  );
}
