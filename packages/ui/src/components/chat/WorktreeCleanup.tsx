import React, { useState } from 'react';
import type { LocalWorktreeEntry } from '../../lib/local-session';

type Translate = (key: string, options?: any) => string;

export interface WorktreeCleanupProps {
  worktrees: LocalWorktreeEntry[];
  worktreeError: string | null;
  /** Branch of the current session's worktree, when it has one;
   * its confirm copy notes the recreate-on-next-message behavior. */
  currentWorktreeBranch?: string;
  /** Removal is blocked while a turn is running. */
  running?: boolean;
  /** Resolves true only when the removal actually happened. */
  onRemoveWorktree: (name: string, commitFirst: boolean) => Promise<boolean>;
  t: Translate;
}

/**
 * Worktree cleanup list with its confirm step. Shared by the legacy
 * side panes and the activity panel so both surfaces offer the same
 * removal behavior.
 */
export function WorktreeCleanup({
  worktrees, worktreeError, currentWorktreeBranch,
  running = false, onRemoveWorktree, t,
}: WorktreeCleanupProps) {
  const [pendingRemoval, setPendingRemoval] =
    useState<LocalWorktreeEntry | null>(null);
  const [removalBusy, setRemovalBusy] = useState(false);

  if (worktrees.length === 0 && !worktreeError) return null;

  return (
    <div>
      {worktrees.length > 0 && (
        <ul className="space-y-1 text-xs text-muted-foreground">
          {worktrees.map((entry) => (
            <li key={entry.name} className="flex items-center gap-2">
              <span className="font-mono">{entry.branch ?? entry.name}</span>
              {entry.missing
                ? <span>{t('chat.local.worktree_missing')}</span>
                : entry.dirty && <span>{t('chat.local.worktree_dirty')}</span>}
              <button type="button" disabled={running}
                onClick={() => setPendingRemoval(entry)}
                className="rounded-md border px-2 py-0.5 hover:bg-muted disabled:opacity-50">
                {t(entry.dirty
                  ? 'chat.local.worktree_commit_remove'
                  : 'chat.local.worktree_remove')}
              </button>
            </li>
          ))}
        </ul>
      )}
      {pendingRemoval && (
        <div role="alertdialog"
          aria-label={t(pendingRemoval.dirty
            ? 'chat.local.worktree_commit_remove'
            : 'chat.local.worktree_remove')}
          className="mt-2 rounded-md border p-2 text-xs">
          <div className="font-mono">
            {pendingRemoval.branch ?? pendingRemoval.name}
          </div>
          <p className="mt-1 text-muted-foreground">
            {t(pendingRemoval.missing
              ? 'chat.local.worktree_remove_missing_desc'
              : pendingRemoval.dirty
                ? 'chat.local.worktree_remove_dirty_desc'
                : 'chat.local.worktree_remove_clean_desc',
            { branch: pendingRemoval.branch ?? pendingRemoval.name })}
          </p>
          {currentWorktreeBranch
            && pendingRemoval.branch === currentWorktreeBranch && (
            <p className="mt-1 text-muted-foreground">
              {t('chat.local.worktree_remove_recreate_desc')}
            </p>
          )}
          <div className="mt-2 flex gap-2">
            <button type="button" disabled={removalBusy}
              onClick={() => setPendingRemoval(null)}
              className="rounded-md border px-2 py-0.5 hover:bg-muted disabled:opacity-50">
              {t('common.cancel')}
            </button>
            <button type="button"
              disabled={removalBusy || running}
              onClick={() => {
                setRemovalBusy(true);
                void onRemoveWorktree(
                  pendingRemoval.name, pendingRemoval.dirty)
                  .then((removed) => {
                    setRemovalBusy(false);
                    if (removed) setPendingRemoval(null);
                  })
                  .catch(() => setRemovalBusy(false));
              }}
              className="rounded-md border px-2 py-0.5 hover:bg-muted disabled:opacity-50">
              {t(pendingRemoval.dirty
                ? 'chat.local.worktree_commit_remove'
                : 'chat.local.worktree_remove')}
            </button>
          </div>
        </div>
      )}
      {worktreeError && (
        <div className="mt-2 text-xs text-status-warning">{worktreeError}</div>
      )}
    </div>
  );
}
