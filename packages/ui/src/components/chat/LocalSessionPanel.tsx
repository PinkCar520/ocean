import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Cpu } from 'lucide-react';
import {
  answerApproval, applyLocalEvent, initialLocalRunState, localAuditEvents,
  LOCAL_AUDIT_PATH,
  type LocalChatEvent, type LocalRunState, type LocalSessionBridge,
  type LocalWorktreeEntry,
} from '../../lib/local-session';
import { DiffCard } from './DiffCard';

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
 * cards, and reports the metadata-only audit batch to the Gateway when
 * the run ends. Audit failure never blocks the local run result.
 */
export function LocalSessionPanel({
  bridge, workspacePaths, sessionId, spaceId, permissionMode, client, t,
}: LocalSessionPanelProps) {
  const [open, setOpen] = useState(false);
  const [prompt, setPrompt] = useState('');
  const [workspace, setWorkspace] = useState<string>('');
  const [worktree, setWorktree] = useState(false);
  const [worktrees, setWorktrees] = useState<LocalWorktreeEntry[]>([]);
  const [worktreeError, setWorktreeError] = useState<string | null>(null);
  const localSessionRef = useRef<string | null>(null);
  const [state, setState] = useState<LocalRunState>(initialLocalRunState);
  const requestRef = useRef<string | null>(null);
  const eventsRef = useRef<LocalChatEvent[]>([]);
  const answersRef = useRef<Array<{ toolName: string; approved: boolean }>>([]);
  const historyRef = useRef<Array<{ role: 'user' | 'assistant'; content: string }>>([]);

  useEffect(() => {
    if (!workspace && workspacePaths.length > 0) setWorkspace(workspacePaths[0]);
  }, [workspace, workspacePaths]);

  const reportAudit = useCallback((requestId: string) => {
    const events = localAuditEvents(eventsRef.current, answersRef.current);
    if (events.length === 0) return;
    void client.post(LOCAL_AUDIT_PATH, {
      spaceId: spaceId ?? 'work', sessionId, runId: requestId, events,
    }).catch(() => undefined);
  }, [client, sessionId, spaceId]);

  useEffect(() => bridge.onLocalChatEvent(({ requestId, event }) => {
    if (requestRef.current !== requestId) return;
    eventsRef.current.push(event);
    setState((previous) => applyLocalEvent(previous, event));
    if (event.type === 'completed') {
      historyRef.current.push({ role: 'assistant', content: event.text });
      reportAudit(requestId);
    } else if (event.type === 'error') {
      reportAudit(requestId);
    }
  }), [bridge, reportAudit]);

  const run = useCallback(async () => {
    const text = prompt.trim();
    if (!text || state.status === 'running') return;
    const requestId = `local-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    requestRef.current = requestId;
    eventsRef.current = [];
    answersRef.current = [];
    setState({ ...initialLocalRunState, status: 'running' });
    setPrompt('');
    historyRef.current.push({ role: 'user', content: text });
    try {
      await bridge.localChat({
        requestId, prompt: text,
        history: historyRef.current.slice(0, -1),
        sessionId: sessionId ?? (localSessionRef.current ??=
          `panel-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`),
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
    answersRef.current.push({ toolName, approved });
    setState((previous) => answerApproval(previous, approvalId));
    void bridge.respondLocalApproval(requestId, approvalId, approved).catch(() => undefined);
  }, [bridge]);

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

        {state.tools.length > 0 && (
          <ul className="mt-2 space-y-1 text-xs text-muted-foreground">
            {state.tools.map((tool) => (
              <li key={tool.toolCallId}>
                <span className="font-mono">{tool.name}</span>
                {tool.ok === undefined ? ` · ${t('chat.local.tool_running')}`
                  : tool.ok ? ` · ${t('chat.local.tool_ok')}` : ` · ${t('chat.local.tool_failed')}`}
                {tool.card && <DiffCard card={tool.card} t={t} />}
              </li>
            ))}
          </ul>
        )}
        {state.classifierOutcomes.map((item, index) => (
          <div key={index} className="mt-1 text-xs text-muted-foreground">
            {t('chat.local.classifier')} <span className="font-mono">{item.toolName}</span>
            {' · '}{item.outcome}
          </div>
        ))}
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
