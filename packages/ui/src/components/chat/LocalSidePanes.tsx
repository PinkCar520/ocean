import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Cpu } from 'lucide-react';
import type { LocalRunState, LocalWorktreeEntry } from '../../lib/local-session';
import { DiffCard } from './DiffCard';
import {
  clampChatPercent, DEFAULT_PANEL_LAYOUT, loadPanelLayout, movePane,
  savePanelLayout, SIDE_PANE_IDS, togglePane,
  type PanelLayout, type SidePaneId,
} from '../../lib/panel-layout';

type Translate = (key: string, options?: any) => string;

export interface LocalSidePanesProps {
  state: LocalRunState;
  workspacePath?: string;
  worktree: boolean;
  onWorktreeChange: (enabled: boolean) => void;
  worktrees: LocalWorktreeEntry[];
  worktreeError: string | null;
  onRemoveWorktree: (name: string) => void;
  t: Translate;
}

/**
 * Side panes for a local-environment conversation (parity batch B):
 * the conversation itself lives in the main message flow; what remains
 * panel-shaped is run status plus the diff/terminal/file/plan panes,
 * keeping the phase-two drag reorder, visibility toggles and persisted
 * split width. No input, history or approval UI lives here anymore.
 */
export function LocalSidePanes({
  state, workspacePath, worktree, onWorktreeChange, worktrees,
  worktreeError, onRemoveWorktree, t,
}: LocalSidePanesProps) {
  const [layout, setLayout] = useState<PanelLayout>(DEFAULT_PANEL_LAYOUT);
  const [dragPane, setDragPane] = useState<SidePaneId | null>(null);
  const splitRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => { setLayout(loadPanelLayout()); }, []);
  const updateLayout = useCallback((next: PanelLayout) => {
    setLayout(next);
    savePanelLayout(next);
  }, []);

  const onDividerPointerDown = useCallback((event: React.PointerEvent) => {
    const container = splitRef.current;
    if (!container) return;
    event.preventDefault();
    const rect = container.getBoundingClientRect();
    const onMove = (move: PointerEvent) => {
      const percent = clampChatPercent(((move.clientX - rect.left) / rect.width) * 100);
      setLayout((previous) => ({ ...previous, chatPercent: percent }));
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      setLayout((previous) => { savePanelLayout(previous); return previous; });
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  }, []);

  return (
    <div className="mx-auto w-full max-w-3xl px-4 pb-2">
      <div className="rounded-lg border p-3">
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

        {workspacePath && (
          <label className="mt-2 flex items-center gap-2 text-xs">
            <input type="checkbox" checked={worktree}
              onChange={(event) => onWorktreeChange(event.target.checked)} />
            {t('chat.local.worktree_toggle')}
          </label>
        )}
        {worktrees.length > 0 && (
          <ul className="mt-2 space-y-1 text-xs text-muted-foreground">
            {worktrees.map((entry) => (
              <li key={entry.name} className="flex items-center gap-2">
                <span className="font-mono">{entry.branch ?? entry.name}</span>
                {entry.dirty && <span>{t('chat.local.worktree_dirty')}</span>}
                <button type="button" disabled={entry.dirty}
                  onClick={() => onRemoveWorktree(entry.name)}
                  className="rounded-md border px-2 py-0.5 hover:bg-muted disabled:opacity-50">
                  {t('chat.local.worktree_remove')}
                </button>
              </li>
            ))}
          </ul>
        )}
        {worktreeError && (
          <div className="mt-2 text-xs text-status-warning">{worktreeError}</div>
        )}

        <div ref={splitRef} className="mt-2 flex items-stretch">
          <div className="min-w-0 pr-2 text-xs text-muted-foreground"
            style={{ width: `${layout.chatPercent}%` }}>
            <div>{t('chat.local.panes.plan_status')}: {t(`chat.local.panes.status.${state.status}`)}</div>
            {workspacePath && <div className="mt-1 break-all font-mono">{workspacePath}</div>}
            {state.status === 'error' && (
              <div className="mt-2 text-status-warning">
                {state.error ?? t('chat.local.failed')}
              </div>
            )}
          </div>
          <div role="separator" aria-orientation="vertical"
            aria-label={t('chat.local.panes.resize')}
            onPointerDown={onDividerPointerDown}
            className="w-1.5 shrink-0 cursor-col-resize rounded bg-muted hover:bg-border" />
          <div className="min-w-0 flex-1 space-y-2 pl-2">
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
                      <DiffCard key={tool.toolCallId} card={tool.card!} t={t} />
                    ))
                    : <div className="mt-1 text-xs text-muted-foreground">{t('chat.local.panes.empty_diff')}</div>
                )}
                {pane === 'terminal' && (
                  state.tools.length > 0 ? (
                    <ul className="mt-1 space-y-0.5 font-mono text-xs text-muted-foreground">
                      {state.tools.map((tool) => (
                        <li key={tool.toolCallId}>
                          {tool.name} · {tool.ok === undefined ? t('chat.local.tool_running')
                            : tool.ok ? t('chat.local.tool_ok') : t('chat.local.tool_failed')}
                        </li>
                      ))}
                    </ul>
                  ) : <div className="mt-1 text-xs text-muted-foreground">{t('chat.local.panes.empty_terminal')}</div>
                )}
                {pane === 'file' && (
                  <ul className="mt-1 space-y-0.5 text-xs text-muted-foreground">
                    {workspacePath && <li className="font-mono">{workspacePath}</li>}
                    {state.tools.filter((tool) => tool.path).map((tool) => (
                      <li key={tool.toolCallId} className="font-mono">{tool.path}</li>
                    ))}
                    {!workspacePath && !state.tools.some((tool) => tool.path) && (
                      <li>{t('chat.local.panes.empty_file')}</li>
                    )}
                  </ul>
                )}
                {pane === 'plan' && (
                  <div className="mt-1 space-y-1 text-xs text-muted-foreground">
                    <div>{t('chat.local.panes.plan_status')}: {t(`chat.local.panes.status.${state.status}`)}</div>
                    {state.permissionMode && (
                      <div>{t('chat.local.panes.plan_permission')}: {state.permissionMode}</div>
                    )}
                    {state.worktree && (
                      <div className="font-mono">{state.worktree.branch}</div>
                    )}
                    <ol className="list-decimal space-y-0.5 pl-4">
                      {state.tools.map((tool) => (
                        <li key={tool.toolCallId}>
                          <span className="font-mono">{tool.name}</span>
                          {tool.ok === undefined ? ` · ${t('chat.local.tool_running')}`
                            : tool.ok ? ` · ${t('chat.local.tool_ok')}` : ` · ${t('chat.local.tool_failed')}`}
                        </li>
                      ))}
                    </ol>
                    {state.classifierOutcomes.map((item, index) => (
                      <div key={index}>
                        {t('chat.local.classifier')} <span className="font-mono">{item.toolName}</span>
                        {' · '}{item.outcome}
                      </div>
                    ))}
                  </div>
                )}
              </section>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
