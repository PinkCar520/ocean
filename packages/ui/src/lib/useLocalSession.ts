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
    }
  }, [sessionId]);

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
      setRunState((previous) => applyLocalEvent(previous, event));
      reportAuditEvent(requestId, event);
      if (event.type === 'completed') {
        turnsRef.current = [
          ...turnsRef.current, { role: 'assistant', content: event.text },
        ];
      }
    });
  }, [bridge, reportAuditEvent]);

  /** Pin the environment to a freshly created session (sticky). */
  const bindEnvironment = useCallback((id: string) => {
    if (!bridge) return;
    recordSessionEnvironment(id, draftEnvironment);
    setEnvironments((previous) => ({ ...previous, [id]: draftEnvironment }));
  }, [bridge, draftEnvironment]);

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
      })));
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
      return true;
    } catch (error) {
      setRunState((previous) => previous.status === 'running'
        ? { ...previous, status: 'error', approvals: [],
            error: error instanceof Error ? error.message : undefined }
        : previous);
      return true;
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

  const removeWorktree = useCallback(async (name: string) => {
    if (!bridge?.removeLocalWorktree || !workspacePath) return;
    try {
      await bridge.removeLocalWorktree(workspacePath, name);
      setWorktreeError(null);
    } catch (error) {
      setWorktreeError(error instanceof Error ? error.message : null);
    }
    void refreshWorktrees();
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
