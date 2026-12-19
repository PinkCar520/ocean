import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Cpu } from 'lucide-react';
import {
  answerApproval, applyLocalEvent, initialLocalRunState, localAuditEvent,
  localAuditStorage, LocalAuditReporter, LOCAL_AUDIT_PATH,
  type LocalChatEvent, type LocalRunState, type LocalSessionBridge,
  type LocalWorktreeEntry,
} from '../../lib/local-session';
import { DiffCard } from './DiffCard';
import {
  clampChatPercent, DEFAULT_PANEL_LAYOUT, loadPanelLayout, movePane,
  savePanelLayout, SIDE_PANE_IDS, togglePane,
  type PanelLayout, type SidePaneId,
} from '../../lib/panel-layout';

type Translate = (key: string, options?: any) => string;

export interface LocalSessionPanelProps {
  bridge: LocalSessionBridge;
  /** Local workspace paths the run may bind; empty means conversation only. */
  workspacePaths: string[];
  sessionId: string | null;
  spaceId?: string;
  permissionMode: 'manual' | 'auto';
  client: { post: <T>(url: string, data?: any) => Promise<T> };
  t: Translate;
}

/**
 * Desktop local session entry: runs one turn on the local Core runtime
 * through the bridge, streams events, answers approval asks, shows diff
 * cards, and reports metadata-only audit events to the Gateway as they
 * arrive (failed posts queue locally and retry). Audit failure never
 * blocks the local run result.
 */
export function LocalSessionPanel({
  bridge, workspacePaths, sessionId, spaceId, permissionMode, client, t,
}: LocalSessionPanelProps) {
  const [open, setOpen] = useState(false);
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
  const [prompt, setPrompt] = useState('');
  const [workspace, setWorkspace] = useState<string>('');
  const [worktree, setWorktree] = useState(false);
  const [worktrees, setWorktrees] = useState<LocalWorktreeEntry[]>([]);
  const [worktreeError, setWorktreeError] = useState<string | null>(null);
  const localSessionRef = useRef<string | null>(null);
  const [state, setState] = useState<LocalRunState>(initialLocalRunState);
  const requestRef = useRef<string | null>(null);
  const historyRef = useRef<Array<{ role: 'user' | 'assistant'; content: string }>>([]);

  useEffect(() => {
    if (!workspace && workspacePaths.length > 0) setWorkspace(workspacePaths[0]);
  }, [workspace, workspacePaths]);

  const auditReporterRef = useRef<LocalAuditReporter | null>(null);
  const auditReporter = useCallback(() => {
    auditReporterRef.current ??= new LocalAuditReporter(
      (batch) => client.post(LOCAL_AUDIT_PATH, batch),
      localAuditStorage(),
    );
    return auditReporterRef.current;
  }, [client]);
  // Retry anything queued by a previous app session.
  useEffect(() => { void auditReporter().flush(); }, [auditReporter]);
  const reportAuditEvent = useCallback((requestId: string, event: LocalChatEvent) => {
    const audit = localAuditEvent(event);
    if (!audit) return;
    auditReporter().enqueue({
      spaceId: spaceId ?? 'work', sessionId, runId: requestId, events: [audit],
    });
  }, [auditReporter, sessionId, spaceId]);

  useEffect(() => bridge.onLocalChatEvent(({ requestId, event }) => {
    if (requestRef.current !== requestId) return;
    setState((previous) => applyLocalEvent(previous, event));
    reportAuditEvent(requestId, event);
    if (event.type === 'completed') {
      historyRef.current.push({ role: 'assistant', content: event.text });
    }
  }), [bridge, reportAuditEvent]);

  const run = useCallback(async () => {
    const text = prompt.trim();
    if (!text || state.status === 'running') return;
    const requestId = `local-${crypto.randomUUID()}`;
    requestRef.current = requestId;
    setState({ ...initialLocalRunState, status: 'running' });
    setPrompt('');
    historyRef.current.push({ role: 'user', content: text });
    try {
      await bridge.localChat({
        requestId, prompt: text,
        history: historyRef.current.slice(0, -1),
        sessionId: sessionId ?? (localSessionRef.current ??=
          `panel-${crypto.randomUUID()}`),
        workspace: workspace || undefined,
        permissionMode,
        worktree: worktree && workspace ? true : undefined,
      });
    } catch (error) {
      setState((previous) => previous.status === 'running'
        ? { ...previous, status: 'error',
            error: error instanceof Error ? error.message : t('chat.local.failed') }
        : previous);
    }
  }, [bridge, permissionMode, prompt, sessionId, state.status, t, workspace, worktree]);

  const refreshWorktrees = useCallback(async () => {
    if (!bridge.listLocalWorktrees || !workspace) { setWorktrees([]); return; }
    try {
      setWorktrees(await bridge.listLocalWorktrees(workspace));
      setWorktreeError(null);
    } catch (error) {
      setWorktreeError(error instanceof Error ? error.message : t('chat.local.worktree_failed'));
    }
  }, [bridge, t, workspace]);

  useEffect(() => { if (open) void refreshWorktrees(); }, [open, refreshWorktrees]);

  const removeWorktree = useCallback(async (name: string) => {
    if (!bridge.removeLocalWorktree || !workspace) return;
    try {
      await bridge.removeLocalWorktree(workspace, name);
      setWorktreeError(null);
    } catch (error) {
      setWorktreeError(error instanceof Error ? error.message : t('chat.local.worktree_failed'));
    }
    void refreshWorktrees();
  }, [bridge, refreshWorktrees, t, workspace]);

  const answer = useCallback((approvalId: string, toolName: string, approved: boolean) => {
    const requestId = requestRef.current;
    if (!requestId) return;
    auditReporter().enqueue({
      spaceId: spaceId ?? 'work', sessionId, runId: requestId,
      events: [{ kind: 'approval', toolName, approved }],
    });
    setState((previous) => answerApproval(previous, approvalId));
    void bridge.respondLocalApproval(requestId, approvalId, approved).catch(() => undefined);
  }, [auditReporter, bridge, sessionId, spaceId]);

  if (!open) {
    return (
      <div className="mx-auto w-full max-w-3xl px-4 pb-2">
        <button type="button" onClick={() => setOpen(true)}
          className="inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs hover:bg-muted">
          <Cpu className="size-3.5" />
          {t('chat.local.open')}
        </button>
      </div>
    );
  }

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
          <button type="button" onClick={() => setOpen(false)}
            className="ml-auto rounded-md border px-2 py-0.5 text-xs hover:bg-muted">
            {t('chat.local.close')}
          </button>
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

        {workspacePaths.length > 0 && (
          <select value={workspace} onChange={(event) => setWorkspace(event.target.value)}
            aria-label={t('chat.local.workspace')}
            className="mt-2 w-full rounded-md border bg-transparent px-2 py-1 text-xs">
            <option value="">{t('chat.local.no_workspace')}</option>
            {workspacePaths.map((path) => (
              <option key={path} value={path}>{path}</option>
            ))}
          </select>
        )}

        {workspace && (
          <label className="mt-2 flex items-center gap-2 text-xs">
            <input type="checkbox" checked={worktree}
              onChange={(event) => setWorktree(event.target.checked)} />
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
                  onClick={() => void removeWorktree(entry.name)}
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
          <div className="min-w-0 pr-2" style={{ width: `${layout.chatPercent}%` }}>
            {state.approvals.map((ask) => (
              <div key={ask.approvalId} className="mt-2 rounded-md border p-2 text-xs">
                <div>{t('chat.local.approval')} <span className="font-mono">{ask.toolName}</span></div>
                <pre className="mt-1 max-h-32 overflow-auto whitespace-pre-wrap break-all text-muted-foreground">
                  {JSON.stringify(ask.input, null, 2)?.slice(0, 2000)}
                </pre>
                <div className="mt-2 flex gap-2">
                  <button type="button" onClick={() => answer(ask.approvalId, ask.toolName, true)}
                    className="rounded-md border px-2.5 py-1 hover:bg-muted">
                    {t('chat.local.approve')}
                  </button>
                  <button type="button" onClick={() => answer(ask.approvalId, ask.toolName, false)}
                    className="rounded-md border px-2.5 py-1 hover:bg-muted">
                    {t('chat.local.deny')}
                  </button>
                </div>
              </div>
            ))}
            {state.text && (
              <div className="mt-2 whitespace-pre-wrap text-sm">{state.text}</div>
            )}
            {state.status === 'error' && (
              <div className="mt-2 text-xs text-status-warning">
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
                    {workspace && <li className="font-mono">{workspace}</li>}
                    {state.tools.filter((tool) => tool.path).map((tool) => (
                      <li key={tool.toolCallId} className="font-mono">{tool.path}</li>
                    ))}
                    {!workspace && !state.tools.some((tool) => tool.path) && (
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

        <div className="mt-2 flex gap-2">
          <input value={prompt} onChange={(event) => setPrompt(event.target.value)}
            onKeyDown={(event) => { if (event.key === 'Enter') void run(); }}
            placeholder={t('chat.local.placeholder')}
            className="min-w-0 flex-1 rounded-md border bg-transparent px-2 py-1.5 text-sm" />
          {state.status === 'running' ? (
            <button type="button"
              onClick={() => { if (requestRef.current) void bridge.cancelLocalChat(requestRef.current); }}
              className="rounded-md border px-3 py-1.5 text-sm hover:bg-muted">
              {t('chat.local.stop')}
            </button>
          ) : (
            <button type="button" onClick={() => void run()}
              className="rounded-md border px-3 py-1.5 text-sm hover:bg-muted">
              {t('chat.local.run')}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
