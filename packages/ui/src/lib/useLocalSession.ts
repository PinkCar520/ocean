'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReasoningEffort } from '@ocean/contracts';
import { wireModelId } from './model-selection';
import {
  answerApproval, applyLocalEvent, initialLocalRunState, insertForkMarker,
  localAuditEvent, localAuditStorage, LocalAuditReporter,
  loadSessionAdditionalDirs, loadSessionEnvironments,
  localRunAssistantMessage, localTurnIndexOf,
  recordSessionAdditionalDirs,
  localTurnsToMessages, localUserMessage,
  recordSessionEnvironment, resolveSessionEnvironment,
  deriveLocalTitle, recordLocalTitle, LOCAL_AUDIT_PATH,
  loadLocalWorktrees, recordLocalWorktree, worktreeMenuVisible,
  type LocalChatEvent, type LocalFlowMessage, type LocalRewindList,
  type LocalRewindPreview, type LocalRewindTarget, type LocalRunState,
  type LocalInquiryResponse, type LocalSessionBridge, type LocalTurn,
  type LocalAttachmentInput, type LocalWorktreeEntry,
  type LocalSandboxStatus,
  type SessionEnvironment,
} from './local-session';

interface UseLocalSessionProps {
  /** Desktop bridge; absent on Web, where every value stays inert. */
  bridge?: LocalSessionBridge;
  sessionId: string | null;
  spaceId?: string;
  permissionMode: 'manual' | 'auto' | 'bypass';
  /** Composer model pick; Auto leaves local routing to the host. */
  selectedModelId?: string;
  /** Composer reasoning-effort pick, same as the cloud request;
   * the host applies it when the local turn runs on DeepSeek. */
  reasoningEffort?: ReasoningEffort;
  /** Workspace bound to this conversation, when one is selected. */
  workspacePath?: string;
  client: { post: <T>(url: string, data?: any) => Promise<T> };
  /** Server execution mark (#3); authoritative over localStorage. */
  serverEnvironment?: 'local' | 'cloud' | null;
  /** Fired once when a local run settles (refresh the sidebar list). */
  onRunSettled?: (sessionId: string) => void;
}

/**
 * Local-environment state for ChatSession (parity batch B): the local
 * conversation IS the main conversation. Turns render through the same
 * message model as cloud turns, the composer routes here when the
 * session environment is local, approvals surface inline, and only the
 * side panes (diff/terminal/file/plan) remain panel-shaped. History
 * restores from ~/.ocean/sessions through the bridge and never syncs
 * to the Gateway; audit reporting stays metadata-only and incremental.
 */
export function useLocalSession({
  bridge, sessionId, spaceId, permissionMode, selectedModelId, reasoningEffort,
  workspacePath, client, serverEnvironment, onRunSettled,
}: UseLocalSessionProps) {
  const [draftEnvironment, setDraftEnvironment] =
    useState<SessionEnvironment>('cloud');
  const [environments, setEnvironments] = useState(loadSessionEnvironments);
  const [historyTurns, setHistoryTurns] = useState<LocalTurn[]>([]);
  const [historyLoadedFor, setHistoryLoadedFor] = useState<string | null>(null);
  const [turnMessages, setTurnMessages] = useState<LocalFlowMessage[]>([]);
  const [runState, setRunState] = useState<LocalRunState>(initialLocalRunState);
  const [worktree, setWorktree] = useState(false);
  const [worktreeBranch, setWorktreeBranch] = useState<string | undefined>(undefined);
  const [workspaceIsGit, setWorkspaceIsGit] = useState<boolean | null>(null);
  const [worktrees, setWorktrees] = useState<LocalWorktreeEntry[]>([]);
  const [worktreeError, setWorktreeError] = useState<string | null>(null);
  const [rewindList, setRewindList] = useState<LocalRewindList | null>(null);
  const [hostSandbox, setHostSandbox] = useState<LocalSandboxStatus | undefined>(undefined);
  // Entry 7: folders added mid-session, per session (renderer record).
  const [additionalDirsBySession, setAdditionalDirsBySession] =
    useState(loadSessionAdditionalDirs);
  const additionalDirectories = sessionId
    ? additionalDirsBySession[sessionId] ?? [] : [];
  const setAdditionalDirectories = useCallback((directories: string[]) => {
    if (!sessionId) return;
    recordSessionAdditionalDirs(sessionId, directories);
    setAdditionalDirsBySession((previous) => Object.fromEntries([
      ...Object.entries(previous).filter(([id]) => id !== sessionId),
      [sessionId, directories],
    ]));
  }, [sessionId]);
  const requestRef = useRef<string | null>(null);
  // Terminal error of the in-flight request (issue 12): the bridge
  // resolves after the error event instead of rejecting, so send()
  // reads this to report failure and the composer can keep the
  // skill chip selection.
  const runErrorRef = useRef<string | null>(null);
  // Tools the user allowed for this session (approval card scope).
  const runMessageIdRef = useRef<string | null>(null);
  const turnsRef = useRef<LocalTurn[]>([]);

  const storedEnvironment = sessionId ? environments[sessionId] : undefined;
  // Server mark is authoritative (#3); localStorage is the fallback for
  // unstamped rows, stored local history the last-resort evidence.
  const environment: SessionEnvironment = !bridge ? 'cloud'
    : sessionId
      ? resolveSessionEnvironment({
          serverEnvironment,
          storedEnvironment,
          hasLocalHistory:
            historyLoadedFor === sessionId && historyTurns.length > 0,
        })
      : draftEnvironment;
  const isLocal = environment === 'local';
  const running = runState.status === 'running';

  // A new conversation starts cloud with worktree off; the previous
  // session's environment choice must not leak into it (#6/#7).
  useEffect(() => {
    if (!sessionId) {
      setDraftEnvironment('cloud');
      setWorktree(false);
      setWorktreeBranch(undefined);
    }
  }, [sessionId]);

  // Worktree switch gating: real host git detection for the bound
  // draft folder, prefetched before the environment pick so the row
  // is there when local opens. Non-git / unbound / undetectable
  // folders show no switch, and a switch left on by a folder change
  // is turned off here instead of failing at send time.
  const gitCheckKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (sessionId || !bridge?.checkLocalWorkspaceGit || !workspacePath) {
      gitCheckKeyRef.current = null;
      setWorkspaceIsGit(null);
      if (!sessionId && !workspacePath) setWorktree(false);
      return;
    }
    // Bridge identity is unstable across renders; detect once per folder.
    if (gitCheckKeyRef.current === workspacePath) return;
    gitCheckKeyRef.current = workspacePath;
    setWorkspaceIsGit(null);
    void bridge.checkLocalWorkspaceGit(workspacePath)
      .then((result) => {
        if (gitCheckKeyRef.current !== workspacePath) return;
        setWorkspaceIsGit(result?.git === true);
        if (result?.git !== true) setWorktree(false);
      })
      .catch(() => {
        if (gitCheckKeyRef.current !== workspacePath) return;
        setWorkspaceIsGit(false);
        setWorktree(false);
      });
  }, [bridge, sessionId, workspacePath]);

  // Locked worktree choice restore: the recorded overlay wins; the
  // host lookup backfills sessions created before the overlay (or on
  // cleared storage) from the worktree that actually exists. Without
  // this, removing the old pane checkbox would silently drop a
  // reopened worktree session back into the main checkout.
  const worktreeRestoreKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (!sessionId) {
      worktreeRestoreKeyRef.current = null;
      return;
    }
    const recorded = loadLocalWorktrees()[sessionId];
    if (recorded) {
      setWorktree(true);
      setWorktreeBranch(recorded);
      return;
    }
    if (!bridge?.getLocalSessionWorktree || !workspacePath) {
      // Recorded '' = choice locked, branch not yet reported.
      setWorktree(recorded !== undefined);
      setWorktreeBranch(undefined);
      return;
    }
    const key = `${sessionId}|${workspacePath}`;
    if (worktreeRestoreKeyRef.current === key) return;
    worktreeRestoreKeyRef.current = key;
    setWorktree(recorded !== undefined);
    setWorktreeBranch(undefined);
    void bridge.getLocalSessionWorktree(workspacePath, sessionId)
      .then((entry) => {
        if (worktreeRestoreKeyRef.current !== key || !entry) return;
        setWorktree(true);
        setWorktreeBranch(entry.branch ?? undefined);
        recordLocalWorktree(sessionId, entry.branch ?? '');
      })
      .catch(() => undefined);
  }, [bridge, sessionId, workspacePath]);

  // Reset per-session state and restore local history into the flow.
  useEffect(() => {
    setTurnMessages([]);
    setRunState(initialLocalRunState);
    setRewindList(null);
    setHistoryTurns([]);
    setHistoryLoadedFor(null);
    turnsRef.current = [];
    requestRef.current = null;
    runMessageIdRef.current = null;
    if (!bridge?.loadLocalHistory || !sessionId) return;
    let active = true;
    void bridge.loadLocalHistory(sessionId, workspacePath)
      .then((turns) => {
        if (!active || !Array.isArray(turns)) return;
        const clean = turns.filter((turn) =>
          (turn?.role === 'user' || turn?.role === 'assistant')
          && typeof turn.content === 'string');
        setHistoryTurns(clean);
        turnsRef.current = clean;
        setHistoryLoadedFor(sessionId);
      })
      .catch(() => { if (active) setHistoryLoadedFor(sessionId); });
    return () => { active = false; };
    // workspacePath is the binding at open time; rebinding mid-session
    // must not reload (and clobber) the flow.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bridge, sessionId]);

  // The bridge object identity is not stable across renders; refresh
  // only when the session/workspace/run-status key actually changes.
  const rewindRefreshKeyRef = useRef<string | null>(null);
  const refreshRewind = useCallback(async (force = false) => {
    if (!bridge?.listLocalRewind || !sessionId || !workspacePath) {
      setRewindList(null);
      return;
    }
    const key = `${sessionId}|${workspacePath}`;
    if (!force && rewindRefreshKeyRef.current === key) return;
    rewindRefreshKeyRef.current = key;
    try {
      setRewindList(await bridge.listLocalRewind(sessionId, workspacePath));
    } catch {
      setRewindList(null);
    }
  }, [bridge, sessionId, workspacePath]);

  useEffect(() => {
    if (isLocal) void refreshRewind();
  }, [isLocal, refreshRewind]);
  useEffect(() => {
    if (runState.status === 'completed' || runState.status === 'error') {
      void refreshRewind(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runState.status]);

  const auditReporterRef = useRef<LocalAuditReporter | null>(null);
  const auditReporter = useCallback(() => {
    auditReporterRef.current ??= new LocalAuditReporter(
      (batch) => client.post(LOCAL_AUDIT_PATH, batch),
      localAuditStorage(),
    );
    return auditReporterRef.current;
  }, [client]);
  useEffect(() => {
    if (bridge) void auditReporter().flush();
  }, [auditReporter, bridge]);

  const reportAuditEvent = useCallback((requestId: string, event: LocalChatEvent) => {
    const audit = localAuditEvent(event);
    if (!audit) return;
    auditReporter().enqueue({
      spaceId: spaceId ?? 'work', sessionId, runId: requestId, events: [audit],
    });
  }, [auditReporter, sessionId, spaceId]);

  useEffect(() => {
    if (!bridge) return;
    return bridge.onLocalChatEvent(({ requestId, event }) => {
      if (requestRef.current !== requestId) return;
      if (event.type === 'error') runErrorRef.current = requestId;
      setRunState((previous) => applyLocalEvent(previous, event));
      if (event.type === 'started' && event.worktree && sessionId) {
        // Host-confirmed branch: fill the overlay placeholder so the
        // sidebar/folder identifiers and reopen restore agree.
        setWorktree(true);
        setWorktreeBranch(event.worktree.branch);
        recordLocalWorktree(sessionId, event.worktree.branch);
      }
      reportAuditEvent(requestId, event);
      if (event.type === 'completed') {
        turnsRef.current = [
          ...turnsRef.current, { role: 'assistant', content: event.text },
        ];
      }
    });
  }, [bridge, reportAuditEvent]);

  /** Pin the environment to a freshly created session (sticky).
   * The worktree choice locks at the same moment: record it so the
   * session keeps its isolation (and identifier) across reopens. */
  const bindEnvironment = useCallback((id: string) => {
    if (!bridge) return;
    recordSessionEnvironment(id, draftEnvironment);
    setEnvironments((previous) => ({ ...previous, [id]: draftEnvironment }));
    if (draftEnvironment === 'local' && worktree && workspacePath) {
      recordLocalWorktree(id);
    }
  }, [bridge, draftEnvironment, worktree, workspacePath]);

  const send = useCallback(async (
    text: string,
    attachments?: Array<LocalAttachmentInput & { previewUrl?: string }>,
    options?: { skillName?: string; webSearch?: boolean },
  ): Promise<boolean> => {
    const prompt = text.trim();
    if (!bridge || !sessionId || !prompt || running) return false;
    const requestId = `local-${crypto.randomUUID()}`;
    const userMessage = localUserMessage(
      `local-user-${requestId}`, prompt,
      attachments?.map((attachment) => ({
        name: attachment.name,
        contentType: attachment.mediaType,
        url: attachment.previewUrl,
      })),
      options?.skillName);
    runMessageIdRef.current = `local-assistant-${requestId}`;
    requestRef.current = requestId;
    setTurnMessages((previous) => [...previous, userMessage]);
    setRunState({ ...initialLocalRunState, status: 'running' });
    const priorTurns = turnsRef.current;
    // Deterministic sidebar title from the first user message (#3),
    // kept in the local overlay; the server row is never renamed.
    if (!priorTurns.some((turn) => turn.role === 'user')) {
      recordLocalTitle(sessionId, deriveLocalTitle(prompt));
    }
    turnsRef.current = [...priorTurns, { role: 'user', content: prompt }];
    runErrorRef.current = null;
    try {
      await bridge.localChat({
        requestId,
        prompt,
        history: priorTurns,
        sessionId,
        workspace: workspacePath,
        permissionMode,
        // Explicit pick wins on the local turn; Auto sends nothing so
        // the host's selection/peak routing decides, as before.
        modelId: wireModelId(selectedModelId),
        reasoningEffort,
        worktree: worktree && workspacePath ? true : undefined,
        attachments: attachments?.length
          ? attachments.map(({ previewUrl: _preview, ...rest }) => rest)
          : undefined,
        additionalDirectories: additionalDirectories.length
          ? additionalDirectories : undefined,
        skillName: options?.skillName,
        webSearch: options?.webSearch,
      });
      // The bridge resolves on the terminal error event too; only a
      // completed turn counts as sent (issue 12).
      return runErrorRef.current !== requestId;
    } catch (error) {
      setRunState((previous) => previous.status === 'running'
        ? { ...previous, status: 'error', approvals: [],
            error: error instanceof Error ? error.message : undefined }
        : previous);
      return false;
    }
  }, [additionalDirectories, bridge, permissionMode, reasoningEffort, running,
    selectedModelId, sessionId, workspacePath, worktree]);

  // When a run settles, freeze its assistant message into the flow so
  // the next turn starts from a clean run state.
  const settledRef = useRef<string | null>(null);
  useEffect(() => {
    if (runState.status !== 'completed' && runState.status !== 'error') return;
    const messageId = runMessageIdRef.current;
    if (!messageId || settledRef.current === messageId) return;
    settledRef.current = messageId;
    setTurnMessages((previous) => [
      ...previous, localRunAssistantMessage(messageId, runState),
    ]);
    // Refresh the sidebar (updatedAt touched server-side by the audit
    // report; title overlay merges on render).
    if (sessionId) onRunSettled?.(sessionId);
  }, [runState, sessionId, onRunSettled]);

  const cancel = useCallback(() => {
    if (bridge && requestRef.current) {
      void bridge.cancelLocalChat(requestRef.current);
    }
  }, [bridge]);

  const answer = useCallback((
    approvalId: string, toolName: string, approved: boolean,
    options?: { feedback?: string; mode?: 'manual' | 'auto' | 'bypass'; ruleScope?: 'session' | 'persistent'; inquiryResponse?: LocalInquiryResponse },
  ) => {
    const requestId = requestRef.current;
    if (!bridge || !requestId) return;
    auditReporter().enqueue({
      spaceId: spaceId ?? 'work', sessionId, runId: requestId,
      events: [{ kind: 'approval', toolName, approved,
        ruleScope: approved ? options?.ruleScope : undefined,
        feedbackPresent: !approved && !!options?.feedback?.trim() }],
    });
    setRunState((previous) => answerApproval(previous, approvalId));
    void bridge.respondLocalApproval(requestId, approvalId, approved, {
      feedback: options?.feedback, mode: options?.mode,
      ruleScope: approved ? options?.ruleScope : undefined,
      inquiryResponse: approved ? options?.inquiryResponse : undefined,
    }).catch(() => undefined);
  }, [auditReporter, bridge, sessionId, spaceId]);

  const refreshWorktrees = useCallback(async () => {
    if (!bridge?.listLocalWorktrees || !workspacePath) {
      setWorktrees([]);
      return;
    }
    try {
      setWorktrees(await bridge.listLocalWorktrees(workspacePath));
      setWorktreeError(null);
    } catch (error) {
      setWorktreeError(error instanceof Error ? error.message : null);
    }
  }, [bridge, workspacePath]);

  useEffect(() => {
    if (isLocal) void refreshWorktrees();
  }, [isLocal, refreshWorktrees, runState.status]);

  // Sandbox status before the first turn (issue 6): the started event
  // only arrives once a run begins, but the Windows no-sandbox bar
  // must be resident before the user sends anything. The run's own
  // status (bound workspace policy) wins once it exists.
  useEffect(() => {
    if (!isLocal || !bridge?.getLocalRuntimeStatus) return;
    let live = true;
    void bridge.getLocalRuntimeStatus()
      .then((status) => { if (live && status?.sandbox) setHostSandbox(status.sandbox); })
      .catch(() => undefined);
    return () => { live = false; };
  }, [bridge, isLocal]);

  /** Returns success so the confirm dialog closes only when the
   * removal actually happened; failures stay visible, never silent. */
  const removeWorktree = useCallback(async (
    name: string, commitFirst = false,
  ): Promise<boolean> => {
    if (!bridge?.removeLocalWorktree || !workspacePath) return false;
    try {
      await bridge.removeLocalWorktree(workspacePath, name, { commitFirst });
      setWorktreeError(null);
      void refreshWorktrees();
      return true;
    } catch (error) {
      setWorktreeError(error instanceof Error
        ? error.message : 'Worktree operation failed.');
      void refreshWorktrees();
      return false;
    }
  }, [bridge, refreshWorktrees, workspacePath]);

  const previewRewind = useCallback(async (
    target: LocalRewindTarget,
  ): Promise<LocalRewindPreview> => {
    if (!bridge?.previewLocalRewind || !sessionId || !workspacePath) {
      throw new Error('Rewind is unavailable for this session.');
    }
    return bridge.previewLocalRewind(sessionId, workspacePath, target);
  }, [bridge, sessionId, workspacePath]);

  /** Apply a previewed rewind. A turn target truncates stored history
   * host-side; reload it so the flow, fork marker and model context
   * all agree. A checkpoint target only rolls back that one write. */
  const applyRewind = useCallback(async (
    target: LocalRewindTarget,
  ): Promise<LocalRewindPreview> => {
    if (!bridge?.applyLocalRewind || !sessionId || !workspacePath) {
      throw new Error('Rewind is unavailable for this session.');
    }
    const result = await bridge.applyLocalRewind(sessionId, workspacePath, target);
    if ('turnIndex' in target && result.conversationTruncated !== false) {
      const turns = bridge.loadLocalHistory
        ? await bridge.loadLocalHistory(sessionId, workspacePath).catch(() => [])
        : [];
      const clean = (Array.isArray(turns) ? turns : []).filter((turn) =>
        (turn?.role === 'user' || turn?.role === 'assistant')
        && typeof turn.content === 'string');
      setHistoryTurns(clean);
      turnsRef.current = clean;
      setTurnMessages([]);
      setRunState(initialLocalRunState);
      runMessageIdRef.current = null;
    }
    await refreshRewind(true);
    return result;
  }, [bridge, refreshRewind, sessionId, workspacePath]);

  const messages = useMemo<LocalFlowMessage[]>(() => {
    if (!isLocal || !sessionId) return [];
    const history = insertForkMarker(
      sessionId, localTurnsToMessages(sessionId, historyTurns),
      rewindList?.fork);
    const live = running && runMessageIdRef.current
      ? [localRunAssistantMessage(runMessageIdRef.current, runState)]
      : [];
    return [...history, ...turnMessages, ...live];
  }, [historyTurns, isLocal, rewindList, runState, running, sessionId, turnMessages]);

  return {
    environment,
    isLocal,
    draftEnvironment,
    setDraftEnvironment,
    bindEnvironment,
    messages,
    runState,
    sandboxStatus: runState.sandbox ?? hostSandbox,
    running,
    send,
    cancel,
    answerApproval: answer,
    worktree,
    setWorktree,
    /** Branch identifier for the folder control / side pane. */
    worktreeBranch: runState.worktree?.branch ?? worktreeBranch,
    /** Menu switch row: local draft + bound git folder, pre-first. */
    worktreeMenuVisible: worktreeMenuVisible({
      environment: draftEnvironment,
      workspacePath,
      workspaceIsGit,
      locked: Boolean(sessionId),
    }),
    additionalDirectories,
    setAdditionalDirectories,
    worktrees,
    worktreeError,
    removeWorktree,
    rewindList,
    previewRewind,
    applyRewind,
    /** Turn index for a flow user message; -1 when not a local turn. */
    turnIndexOf: (messageId: string) => localTurnIndexOf(messages, messageId),
  };
}
