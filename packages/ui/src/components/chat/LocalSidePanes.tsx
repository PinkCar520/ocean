import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Cpu } from 'lucide-react';
import type { LocalRunState, LocalSessionBridge, LocalWorktreeEntry } from '../../lib/local-session';
import { TerminalPane } from './TerminalPane';
import { FilePane, type FilePaneLoader } from './FilePane';
import { DiffCard } from './DiffCard';
import {
  DEFAULT_PANEL_LAYOUT, loadPanelLayout, movePane,
  savePanelLayout, SIDE_PANE_IDS, togglePane,
  type PanelLayout, type SidePaneId,
} from '../../lib/panel-layout';

type Translate = (key: string, options?: any) => string;

export interface LocalSidePanesProps {
  state: LocalRunState;
  workspacePath?: string;
  worktrees: LocalWorktreeEntry[];
  worktreeError: string | null;
  /** Branch of the current session's worktree, when it has one;
   * its confirm copy notes the recreate-on-next-message behavior. */
  currentWorktreeBranch?: string;
  /** Resolves true only when the removal actually happened. */
  onRemoveWorktree: (name: string, commitFirst: boolean) => Promise<boolean>;
  /** Desktop bridge for the real terminal/file panes (A7). */
  bridge?: LocalSessionBridge;
  permissionMode?: 'manual' | 'auto' | 'bypass';
  /** Diff-card checkpoint revert (#5), same dialog as the flow. */
  onRevertCheckpoint?: (checkpointId: string) => void;
  t: Translate;
}

/**
 * Side panes for a local-environment conversation (parity batch B):
 * the conversation itself lives in the main message flow; what remains
 * panel-shaped is run status plus the diff/terminal/file panes,
 * keeping the phase-two drag reorder, visibility toggles and persisted
 * split width. No input, history or approval UI lives here anymore.
 */
export function LocalSidePanes({
  state, workspacePath, worktrees,
  worktreeError, currentWorktreeBranch, onRemoveWorktree,
  onRevertCheckpoint, bridge,
  permissionMode = 'auto', t,
}: LocalSidePanesProps) {
  const [layout, setLayout] = useState<PanelLayout>(DEFAULT_PANEL_LAYOUT);
  const [dragPane, setDragPane] = useState<SidePaneId | null>(null);
  const [pendingRemoval, setPendingRemoval] =
    useState<LocalWorktreeEntry | null>(null);
  const [removalBusy, setRemovalBusy] = useState(false);

  useEffect(() => { setLayout(loadPanelLayout()); }, []);
  const updateLayout = useCallback((next: PanelLayout) => {
    setLayout(next);
    savePanelLayout(next);
  }, []);
  const listLocalFiles = bridge?.listLocalFiles;
  const readLocalFile = bridge?.readLocalFile;
  const writeLocalFile = bridge?.writeLocalFile;
  const fileLoader = useMemo<FilePaneLoader | undefined>(() =>
    listLocalFiles && readLocalFile && workspacePath
      ? {
          list: (path) => listLocalFiles(workspacePath, path),
          read: (path) => readLocalFile(workspacePath, path),
          write: writeLocalFile
            ? (request) => writeLocalFile({
                workspace: workspacePath, permissionMode, ...request,
              })
            : undefined,
        }
      : undefined,
  [listLocalFiles, readLocalFile, writeLocalFile, workspacePath, permissionMode]);


  return (
    <aside data-local-side-panes className="hidden h-full w-80 shrink-0 flex-col overflow-y-auto border-l border-border bg-background p-3 lg:flex">
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1.5 text-xs font-medium">
            <Cpu className="size-3.5" />
            {t('chat.local.title')}
          </span>
          {state.model && (
            <span className="text-xs text-muted-foreground">
              {state.model.id} · {t(`chat.local.price_tier.${state.priceTier ?? 'offPeak'}`)}
              {state.permissionMode ? ` · ${state.permissionMode}` : ''}
            </span>
          )}
          {state.worktree && (
            <span className="text-xs text-muted-foreground">
              {t('chat.local.worktree_branch')} <span className="font-mono">{state.worktree.branch}</span>
            </span>
          )}
          {state.sandbox && !state.sandbox.available && (
            <span className="text-xs text-status-warning">{t('chat.local.no_sandbox')}</span>
          )}
          {(state.sandbox?.warnings ?? []).map((warning) => (
            <span key={warning} role="alert" data-sandbox-env-warning className="text-xs text-status-warning">{warning}</span>
          ))}
        </div>
        <div className="mt-2 flex flex-wrap gap-1" role="group"
          aria-label={t('chat.local.panes.label')}>
          {SIDE_PANE_IDS.map((pane) => (
            <button key={pane} type="button"
              aria-pressed={layout.visible.includes(pane)}
              onClick={() => updateLayout(togglePane(layout, pane))}
              className={layout.visible.includes(pane)
                ? 'rounded-md border bg-muted px-2 py-0.5 text-xs'
                : 'rounded-md border px-2 py-0.5 text-xs text-muted-foreground hover:bg-muted'}>
              {t(`chat.local.panes.${pane}`)}
            </button>
          ))}
        </div>

        {worktrees.length > 0 && (
          <ul className="mt-2 space-y-1 text-xs text-muted-foreground">
            {worktrees.map((entry) => (
              <li key={entry.name} className="flex items-center gap-2">
                <span className="font-mono">{entry.branch ?? entry.name}</span>
                {entry.missing
                  ? <span>{t('chat.local.worktree_missing')}</span>
                  : entry.dirty && <span>{t('chat.local.worktree_dirty')}</span>}
                <button type="button" disabled={state.status === 'running'}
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
                disabled={removalBusy || state.status === 'running'}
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

        <div className="mt-2 flex flex-col">
          <div className="min-w-0 text-xs text-muted-foreground">
            {workspacePath && <div className="mt-1 break-all font-mono">{workspacePath}</div>}
            {state.status === 'error' && (
              <div className="mt-2 text-status-warning">
                {state.error ?? t('chat.local.failed')}
              </div>
            )}
          </div>
          <div className="mt-2 min-w-0 space-y-2">
            {layout.order.filter((pane) => layout.visible.includes(pane)).map((pane) => (
              <section key={pane} draggable
                onDragStart={() => setDragPane(pane)}
                onDragOver={(event) => event.preventDefault()}
                onDrop={() => {
                  if (dragPane) updateLayout(movePane(layout, dragPane, pane));
                  setDragPane(null);
                }}
                className="rounded-md border p-2">
                <div className="cursor-grab text-xs font-medium">
                  {t(`chat.local.panes.${pane}`)}
                </div>
                {pane === 'diff' && (
                  state.tools.some((tool) => tool.card)
                    ? state.tools.filter((tool) => tool.card).map((tool) => (
                      <DiffCard
                        key={tool.toolCallId}
                        card={tool.card!}
                        t={t}
                        onRevert={tool.checkpointId && onRevertCheckpoint
                          ? () => onRevertCheckpoint(tool.checkpointId!)
                          : undefined}
                      />
                    ))
                    : <div className="mt-1 text-xs text-muted-foreground">{t('chat.local.panes.empty_diff')}</div>
                )}
                {pane === 'terminal' && (
                  <TerminalPane bridge={bridge} workspacePath={workspacePath}
                    permissionMode={permissionMode} t={t} />
                )}
                {pane === 'file' && (
                  <FilePane loader={fileLoader} permissionMode={permissionMode} t={t} />
                )}
              </section>
            ))}
          </div>
        </div>
    </aside>
  );
}
