'use client';
import React, { useState } from 'react';
import type { TodoSnapshot, TodoStepStatus } from '@ocean/contracts';
import { cn } from '../../lib/utils';

const MARK: Record<TodoStepStatus, string> = {
  pending: '○', in_progress: '◐', completed: '●',
  failed: '✕', interrupted: '⊘', pending_confirmation: '?',
};

/** System component: progress derived from evidence, never model self-report. */
export function TodoBar({ snapshot, t, onConfirmStep }: {
  snapshot: TodoSnapshot;
  t: (key: string, vars?: Record<string, string | number>) => string;
  onConfirmStep?: (stepId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const total = snapshot.steps.length;
  const completed = snapshot.steps.filter(s => s.status === 'completed').length;
  const current = snapshot.steps.find(s => s.status === 'in_progress')
    ?? snapshot.steps.find(s => s.status === 'pending_confirmation')
    ?? snapshot.steps.find(s => s.status === 'pending')
    ?? snapshot.steps[total - 1];
  const stale = snapshot.toolCallsSinceUpdate >= 8 && !snapshot.closed;
  return (
    <div className="mx-auto w-full max-w-3xl px-4 pb-2">
      <div className="rounded-lg border bg-muted/40 px-3 py-2 text-xs">
        <button type="button" className="flex w-full items-center gap-2 text-left"
          aria-expanded={open} onClick={() => setOpen(v => !v)}>
          <span className="min-w-0 flex-1 truncate">
            {current ? `${MARK[current.status]} ${current.title}` : t('chat.todo.done')}
          </span>
          {stale && <span className="shrink-0 text-muted-foreground">{t('chat.todo.stale', { count: snapshot.toolCallsSinceUpdate })}</span>}
          <span className="h-1.5 w-32 shrink-0 overflow-hidden rounded bg-border" aria-hidden>
            <span className="block h-full bg-primary transition-all" style={{ width: `${total ? (completed / total) * 100 : 0}%` }} />
          </span>
          <span className="shrink-0 tabular-nums text-muted-foreground">{completed}/{total}</span>
        </button>
        {open && (
          <ul className="mt-2 space-y-1 border-t pt-2">
            {snapshot.steps.map(step => (
              <li key={step.id} className="flex items-center gap-2">
                <span aria-hidden>{MARK[step.status]}</span>
                <span className={cn('min-w-0 flex-1 truncate', step.status === 'completed' && 'text-muted-foreground line-through')}>
                  {step.title}
                </span>
                <span className="shrink-0 text-muted-foreground">{t(`chat.todo.status.${step.status}`)}</span>
                {step.status === 'pending_confirmation' && onConfirmStep && (
                  <button type="button" className="shrink-0 rounded border px-1.5 py-0.5 hover:bg-muted"
                    onClick={() => onConfirmStep(step.id)}>
                    {t('chat.todo.confirm')}
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
