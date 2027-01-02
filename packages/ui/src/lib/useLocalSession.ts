'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReasoningEffort } from '@ocean/contracts';
import { wireModelId } from './model-selection';
import { shouldSelfHealHistory } from './session-reliability';
import {
  answerApproval, applyLocalEvent, initialLocalRunState, insertForkMarker,
  localAuditEvent, localAuditStorage, LocalAuditReporter,
  loadSessionAdditionalDirs, loadSessionEnvironments,
  localRunAssistantMessage, localTurnIndexOf,
  recordSessionAdditionalDirs,
  localTurnsToMessages, localUserMessage,
  recordSessionEnvironment, resolveSessionEnvironment,
  deriveLocalTitle, recordLocalTitle, LOCAL_AUDIT_PATH,
  loadLocalBranches, loadLocalWorktrees, recordLocalBranch,
  recordLocalWorktree, branchPillVisible, applyBranchPick,
  defaultDraftEnvironment,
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
  /** Workspace node online (docs/specs/session-reliability.md): a late online transition
   * re-reads an empty/failed history once, never over shown turns. */
  hostOnline?: boolean;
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
  workspacePath, client, serverEnvironment, onRunSettled, hostOnline,
}: UseLocalSessionProps) {
  const [draftEnvironment, setDraftEnvironment] =
    useState<SessionEnvironment>(() => defaultDraftEnvironment(Boolean(bridge)));
  const [environments, setEnvironments] = useState(loadSessionEnvironments);
  const [historyTurns, setHistoryTurns] = useState<LocalTurn[]>([]);
  const [historyLoadedFor, setHistoryLoadedFor] = useState<string | null>(null);
  // docs/specs/session-reliability.md history reliability state: stored workspace attribution,
  // explicit read failure (never an empty fake), rich-transcript
  // form, and a pending-save failure with retry.
  const [historyWorkspacePath, setHistoryWorkspacePath] =
    useState<string | null>(null);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [historySaveError, setHistorySaveError] =
    useState<string | null>(null);
  const [historyExists, setHistoryExists] = useState(false);
  const historyLoadSeqRef = useRef(0);
  const historyInFlightRef = useRef(false);
  // Reactive twin of the in-flight ref: the conversation column stays blank
  // only while a read is actually running, so a read that never starts (no
  // bridge, skipped session) can never leave a placeholder on screen.
  const [historyReading, setHistoryReading] = useState(false);
  const [turnMessages, setTurnMessages] = useState<LocalFlowMessage[]>([]);
  const [runState, setRunState] = useState<LocalRunState>(initialLocalRunState);
  // Last provider-measured usage, keyed to its session (§8):
  // survives the next run's started reset, never crosses sessions.
  const [measuredUsage, setMeasuredUsage] = useState<{
    sessionId: string; inputTokens: number; outputTokens?: number;
  } | null>(null);
  const [worktree, setWorktreeState] = useState(false);
  const [worktreeBranch, setWorktreeBranch] = useState<string | undefined>(undefined);
  const [workspaceIsGit, setWorkspaceIsGit] = useState<boolean | null>(null);
  // "Where to work" branch pick: host branch list for the bound
  // folder, the checked-out branch, and the branch this session is
  // based on (draft pick, then the recorded locked pick).
  const [branches, setBranches] = useState<string[]>([]);
  const [currentBranch, setCurrentBranch] = useState<string | null>(null);
  const [selectedBranch, setSelectedBranchState] =
    useState<string | undefined>(undefined);
  const branchPickRef = useRef<{ path: string; branch: string } | null>(null);
  const branchInitKeyRef = useRef<string | null>(null);
  // Immediate-switch refusal (dirty/conflict/missing branch),
  // shown inside "Where to work"; the pill stays on the old
  // branch and the failed pick is never recorded.
  const [branchError, setBranchError] = useState<string | null>(null);
  const branchPickSeqRef = useRef(0);
  // The pick is applied when selected (worktree off) or by the
  // host on the first turn (worktree base); the first send still
  // carries it as a no-op guard. Afterwards the agent may branch
  // freely and later turns must not force the checkout back.
  const branchAppliedRef = useRef(false);
  // Draft pick pinned at session creation, with the folder it was
  // picked in. The first send must apply it in that folder: if the
  // workspace resolution ever lands elsewhere (or nowhere), refuse
  // visibly instead of switching the wrong repository or silently
  // dropping the pick.
  const pendingBranchRef = useRef<{
    sessionId: string; path: string; branch: string;
  } | null>(null);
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
  // Bridge identity is recreated per render by the Desktop shell;
  // effects that reset or subscribe must key on presence/session,
  // never identity, or a parent rerender wipes the live flow.
  const bridgeRef = useRef(bridge);
  bridgeRef.current = bridge;
  // Terminal error of the in-flight request (issue 12): the bridge
  // resolves after the error event instead of rejecting, so send()
  // reads this to report failure and the composer can keep the
  // skill chip selection.
  const runErrorRef = useRef<string | null>(null);
  /** @ reference abort (composer spec): the host refused the
   *  reference before the model ran, so the optimistic user
   *  message is removed and the composer marks the card failed
   *  with this reason instead of leaving a phantom turn. */
  const [referenceFailure, setReferenceFailure] = useState<{
    requestId: string; referencePath: string; message: string;
  } | null>(null);
  const referenceFailureRef = useRef<{
    requestId: string; referencePath: string; message: string;
  } | null>(null);
  const settledRef = useRef<string | null>(null);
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
          // A stored file (corrupt or pending-only included) is
          // local evidence even without an environment stamp;
          // resolving cloud would hide its banner (docs/specs/session-reliability.md).
          hasLocalHistory: historyLoadedFor === sessionId
            && (historyExists || historyTurns.length > 0),
        })
      : draftEnvironment;
  const isLocal = environment === 'local';
  // Source known (§6): server/stored stamp, or a completed local
  // history read (exists or not) decides local vs cloud. Until
  // then cloud session reads must wait instead of guessing.
  const environmentKnown = !bridge || !sessionId
    || Boolean(serverEnvironment) || Boolean(storedEnvironment)
    || (historyLoadedFor === sessionId && !historyError);
  const running = runState.status === 'running';

  // A new conversation resets to the draft default (Desktop local,
  // Web cloud) with worktree off; the previous session's
  // environment choice must not leak into it (#6/#7). Keyed on
  // bridge presence, not identity: the bridge object is recreated
  // per render and must not reset a pick the user just made.
  const hasBridge = Boolean(bridge);
  useEffect(() => {
    if (!sessionId) {
      setDraftEnvironment(defaultDraftEnvironment(hasBridge));
      setWorktreeState(false);
      setWorktreeBranch(undefined);
      branchPickRef.current = null;
      branchAppliedRef.current = false;
    }
  }, [sessionId, hasBridge]);

  // Branch pill gating + list: real host git branches for the bound
  // folder, prefetched before the environment pick so the pill is
  // there when local opens. Non-git / unbound / undetectable folders
  // show no pill, and a worktree switch left on by a folder change
  // is turned off here instead of failing at send time.
  const branchFetchKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (!bridge?.listLocalBranches || !workspacePath) {
      branchFetchKeyRef.current = null;
      setWorkspaceIsGit(null);
      setBranches([]);
      setCurrentBranch(null);
      if (!sessionId && !workspacePath) setWorktreeState(false);
      return;
    }
    // Bridge identity is unstable across renders; fetch once per folder.
    if (branchFetchKeyRef.current === workspacePath) return;
    branchFetchKeyRef.current = workspacePath;
    setWorkspaceIsGit(null);
    void bridge.listLocalBranches(workspacePath)
      .then((result) => {
        if (branchFetchKeyRef.current !== workspacePath) return;
        const git = result?.git === true;
        setWorkspaceIsGit(git);
        setBranches(git && Array.isArray(result.branches)
          ? result.branches.filter(branch => typeof branch === 'string')
          : []);
        setCurrentBranch(git && typeof result.current === 'string'
          ? result.current : null);
        if (!git && !sessionId) setWorktreeState(false);
      })
      .catch(() => {
        if (branchFetchKeyRef.current !== workspacePath) return;
        setWorkspaceIsGit(false);
        setBranches([]);
        setCurrentBranch(null);
        if (!sessionId) setWorktreeState(false);
      });
  }, [bridge, sessionId, workspacePath]);

  // Selection follows host truth until the user picks: a draft
  // defaults to the checked-out branch of the bound folder (a pick
  // survives folder round-trips), a locked session shows its
  // recorded pick, falling back to the checked-out branch for
  // sessions that predate the pick.
  useEffect(() => {
    if (workspaceIsGit !== true) {
      if (!sessionId) setSelectedBranchState(undefined);
      return;
    }
    if (sessionId) {
      // Initialize once per session+folder, after host truth loads;
      // a just-created session reads back the pick bindEnvironment
      // recorded, a reopened one its locked pick.
      const key = `${sessionId}|${workspacePath ?? ''}`;
      if (branchInitKeyRef.current === key) return;
      branchInitKeyRef.current = key;
      setSelectedBranchState(
        loadLocalBranches()[sessionId] ?? currentBranch ?? undefined);
      return;
    }
    branchInitKeyRef.current = null;
    const pick = branchPickRef.current;
    setSelectedBranchState(
      pick && pick.path === workspacePath && branches.includes(pick.branch)
        ? pick.branch
        : currentBranch ?? undefined);
  }, [branches, currentBranch, sessionId, workspaceIsGit, workspacePath]);

  // Selecting a branch switches the bound folder immediately
  // (New worktree off); with worktree on the pick only records
  // the base branch and the main checkout does not move. A
  // refused switch keeps the pill on the old branch, records
  // nothing, and surfaces the reason in the menu.
  const setSelectedBranch = useCallback((branch: string) => {
    const seq = ++branchPickSeqRef.current;
    void applyBranchPick({
      worktree,
      workspacePath,
      branch,
      currentBranch,
      switchBranch: bridge?.switchLocalBranch,
    }).then(() => {
      if (branchPickSeqRef.current !== seq) return;
      if (workspacePath) {
        branchPickRef.current = { path: workspacePath, branch };
      }
      setSelectedBranchState(branch);
      if (!worktree) setCurrentBranch(branch);
      setBranchError(null);
    }).catch((error: unknown) => {
      if (branchPickSeqRef.current !== seq) return;
      setBranchError(error instanceof Error
        ? error.message : `Cannot switch to branch ${branch}.`);
    });
  }, [bridge, currentBranch, workspacePath, worktree]);

  // Toggling New worktree off with a base pick that differs from
  // the checkout applies that pick immediately, same refusal
  // rules; a refusal keeps worktree on so the pick stays a base
  // instead of silently becoming the session branch.
  const setWorktree = useCallback((enabled: boolean) => {
    if (enabled || !selectedBranch || selectedBranch === currentBranch) {
      setWorktreeState(enabled);
      if (enabled) setBranchError(null);
      return;
    }
    const seq = ++branchPickSeqRef.current;
    void applyBranchPick({
      worktree: false,
      workspacePath,
      branch: selectedBranch,
      currentBranch,
      switchBranch: bridge?.switchLocalBranch,
    }).then(() => {
      if (branchPickSeqRef.current !== seq) return;
      setWorktreeState(false);
      setCurrentBranch(selectedBranch);
      setBranchError(null);
    }).catch((error: unknown) => {
      if (branchPickSeqRef.current !== seq) return;
      setBranchError(error instanceof Error
        ? error.message : `Cannot switch to branch ${selectedBranch}.`);
    });
  }, [bridge, currentBranch, selectedBranch, workspacePath]);

  // A refusal belongs to the folder it happened in.
  useEffect(() => { setBranchError(null); }, [workspacePath]);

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
      setWorktreeState(true);
      setWorktreeBranch(recorded);
      return;
    }
    if (!bridge?.getLocalSessionWorktree || !workspacePath) {
      // Recorded '' = choice locked, branch not yet reported.
      setWorktreeState(recorded !== undefined);
      setWorktreeBranch(undefined);
      return;
    }
    const key = `${sessionId}|${workspacePath}`;
    if (worktreeRestoreKeyRef.current === key) return;
    worktreeRestoreKeyRef.current = key;
    setWorktreeState(recorded !== undefined);
    setWorktreeBranch(undefined);
    void bridge.getLocalSessionWorktree(workspacePath, sessionId)
      .then((entry) => {
        if (worktreeRestoreKeyRef.current !== key || !entry) return;
        setWorktreeState(true);
        setWorktreeBranch(entry.branch ?? undefined);
        recordLocalWorktree(sessionId, entry.branch ?? '');
      })
      .catch(() => undefined);
  }, [bridge, sessionId, workspacePath]);

  // One history read by session id alone (docs/specs/session-reliability.md). Success restores
  // turns + stored workspace; failure is explicit state, never an
  // empty history, and shown messages are never cleared by it.
  const loadHistoryOnce = useCallback(async (
    id: string,
    seq: number,
  ): Promise<boolean> => {
    const load = bridgeRef.current?.loadLocalHistory;
    if (!load) return false;
    historyInFlightRef.current = true;
    setHistoryReading(true);
    try {
      const result = await load(id);
      if (historyLoadSeqRef.current !== seq) return true;
      const clean = (result.turns ?? []).filter((turn) =>
        (turn?.role === 'user' || turn?.role === 'assistant')
        && typeof turn.content === 'string')
        .map((turn) => ({
          role: turn.role, content: turn.content,
          ...(turn.skillName ? { skillName: turn.skillName } : {}),
          ...(Array.isArray(turn.parts) && turn.parts.length
            ? { parts: turn.parts } : {}),
        }));
      setHistoryTurns(clean);
      turnsRef.current = clean;
      setHistoryWorkspacePath(result.workspacePath ?? null);
      setHistoryExists(Boolean(result.exists));
      // Corrupt file and pending save failure re-surface on
      // every reopen, including after switching away and back.
      setHistoryError(result.unreadable
        ? result.error ?? 'Local history could not be read.'
        : null);
      setHistorySaveError(result.saveError ?? null);
      branchAppliedRef.current =
        clean.some((turn) => turn.role === 'user')
        || Boolean(result.unreadable);
      setHistoryLoadedFor(id);
      return true;
    } catch (error) {
      if (historyLoadSeqRef.current !== seq) return true;
      setHistoryError(error instanceof Error
        ? error.message : 'Local history could not be read.');
      // Unknown history: do not risk switching the checkout of a
      // session that may already have run. A just-created session
      // is the exception: its pick was pinned at creation.
      branchAppliedRef.current =
        pendingBranchRef.current?.sessionId !== id;
      setHistoryLoadedFor(id);
      return false;
    } finally {
      if (historyLoadSeqRef.current === seq) {
        historyInFlightRef.current = false;
        setHistoryReading(false);
      }
    }
  }, []);

  /** Bounded backoff auto-retry, then the banner waits (docs/specs/session-reliability.md). */
  const loadHistoryWithRetry = useCallback(async (id: string) => {
    const seq = ++historyLoadSeqRef.current;
    for (const delay of [0, 500, 1500, 4000]) {
      if (delay) {
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
      if (historyLoadSeqRef.current !== seq) return;
      if (await loadHistoryOnce(id, seq)) return;
    }
  }, [loadHistoryOnce]);

  const retryHistory = useCallback(() => {
    if (sessionId) void loadHistoryWithRetry(sessionId);
  }, [loadHistoryWithRetry, sessionId]);

  const retryHistorySave = useCallback(async () => {
    if (!sessionId) return;
    try {
      await bridgeRef.current?.retryLocalHistorySave?.(sessionId);
      setHistorySaveError(null);
    } catch (error) {
      setHistorySaveError(error instanceof Error
        ? error.message : 'Local history could not be saved.');
    }
  }, [sessionId]);

  // Reset per-session state and restore local history into the flow.
  useEffect(() => {
    setTurnMessages([]);
    setRunState(initialLocalRunState);
    setRewindList(null);
    setHistoryTurns([]);
    setHistoryLoadedFor(null);
    setHistoryWorkspacePath(null);
    setHistoryError(null);
    setHistorySaveError(null);
    setHistoryExists(false);
    turnsRef.current = [];
    branchAppliedRef.current = false;
    requestRef.current = null;
    runMessageIdRef.current = null;
    if (!bridgeRef.current?.loadLocalHistory || !sessionId) return;
    void loadHistoryWithRetry(sessionId);
    return () => { historyLoadSeqRef.current += 1; };
    // workspacePath is the binding at open time; rebinding mid-session
    // must not reload (and clobber) the flow. Bridge identity changes
    // every render and must not reset the flow either: presence only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasBridge, loadHistoryWithRetry, sessionId]);

  // Late-arriving directory / node binding self-heals (docs/specs/session-reliability.md): when
  // the bound folder lands after open and history is empty or the
  // last read failed, re-read once — never over shown messages or
  // a running turn.
  const previousWorkspaceRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    const previous = previousWorkspaceRef.current;
    previousWorkspaceRef.current = workspacePath;
    if (!workspacePath || previous === workspacePath) return;
    if (historyInFlightRef.current) return;
    if (!shouldSelfHealHistory({
      sessionId, historyLoadedFor,
      historyTurnCount: historyTurns.length,
      historyError: Boolean(historyError),
      turnMessageCount: turnMessages.length, running,
    })) return;
    void loadHistoryWithRetry(sessionId!);
  }, [
    historyError, historyLoadedFor, historyTurns.length,
    loadHistoryWithRetry, running, sessionId, turnMessages.length,
    workspacePath,
  ]);

  // Node coming online late self-heals the open session too, not
  // only the sidebar list (docs/specs/session-reliability.md).
  const previousHostOnlineRef = useRef(hostOnline);
  useEffect(() => {
    const previous = previousHostOnlineRef.current;
    previousHostOnlineRef.current = hostOnline;
    if (previous || !hostOnline || historyInFlightRef.current) return;
    if (!shouldSelfHealHistory({
      sessionId, historyLoadedFor,
      historyTurnCount: historyTurns.length,
      historyError: Boolean(historyError),
      turnMessageCount: turnMessages.length, running,
    })) return;
    void loadHistoryWithRetry(sessionId!);
  }, [
    historyError, historyLoadedFor, historyTurns.length, hostOnline,
    loadHistoryWithRetry, running, sessionId, turnMessages.length,
  ]);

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
      setRewindList(await bridge.listLocalRewind(
        sessionId, workspacePath, additionalDirectories));
    } catch {
      setRewindList(null);
    }
  }, [additionalDirectories, bridge, sessionId, workspacePath]);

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
    if (hasBridge) void auditReporter().flush();
  }, [auditReporter, hasBridge]);

  const reportAuditEvent = useCallback((requestId: string, event: LocalChatEvent) => {
    const audit = localAuditEvent(event);
    if (!audit) return;
    auditReporter().enqueue({
      spaceId: spaceId ?? 'work', sessionId, runId: requestId, events: [audit],
    });
  }, [auditReporter, sessionId, spaceId]);

  useEffect(() => {
    if (!hasBridge) return;
    return bridgeRef.current!.onLocalChatEvent(({ requestId, event }) => {
      // Save outcomes belong to the session, not the request (docs/specs/session-reliability.md):
      // the turn result stands, the banner carries the failure.
      if (event.type === 'history-save-error'
          && event.sessionId === sessionId) {
        setHistorySaveError(event.message);
        return;
      }
      if (event.type === 'history-saved' && event.sessionId === sessionId) {
        setHistorySaveError(null);
        return;
      }
      if (requestRef.current !== requestId) return;
      if (event.type === 'error' && event.referencePath) {
        runErrorRef.current = requestId;
        const failure = {
          requestId, referencePath: event.referencePath,
          message: event.message,
        };
        referenceFailureRef.current = failure;
        setReferenceFailure(failure);
        setTurnMessages((previous) => previous.filter(
          (message) => message.id !== `local-user-${requestId}`));
        if (runMessageIdRef.current) {
          settledRef.current = runMessageIdRef.current;
        }
        setRunState(initialLocalRunState);
        reportAuditEvent(requestId, event);
        return;
      }
      if (event.type === 'error') runErrorRef.current = requestId;
      setRunState((previous) => applyLocalEvent(previous, event));
      if (event.type === 'started' && event.worktree && sessionId) {
        // Host-confirmed branch: fill the overlay placeholder so the
        // sidebar/folder identifiers and reopen restore agree.
        setWorktreeState(true);
        setWorktreeBranch(event.worktree.branch);
        recordLocalWorktree(sessionId, event.worktree.branch);
      }
      reportAuditEvent(requestId, event);
      if (event.type === 'completed') {
        turnsRef.current = [
          ...turnsRef.current, { role: 'assistant', content: event.text },
        ];
        if (event.usage && sessionId) {
          setMeasuredUsage({ sessionId, ...event.usage });
        }
      }
    });
  }, [hasBridge, reportAuditEvent, sessionId]);

  /** Pin the environment to a freshly created session (sticky).
   * The worktree choice locks at the same moment: record it so the
   * session keeps its isolation (and identifier) across reopens. */
  const bindEnvironment = useCallback((id: string) => {
    if (!bridge) return;
    recordSessionEnvironment(id, draftEnvironment);
    setEnvironments((previous) => ({ ...previous, [id]: draftEnvironment }));
    if (draftEnvironment === 'local' && workspacePath) {
      if (worktree) recordLocalWorktree(id);
      if (selectedBranch) {
        recordLocalBranch(id, selectedBranch);
        pendingBranchRef.current = {
          sessionId: id, path: workspacePath, branch: selectedBranch,
        };
      }
    }
    branchPickRef.current = null;
  }, [bridge, draftEnvironment, selectedBranch, worktree, workspacePath]);

  const send = useCallback(async (
    text: string,
    attachments?: Array<LocalAttachmentInput & { previewUrl?: string }>,
    options?: { skillName?: string; webSearch?: boolean; knowledge?: boolean; memoryEnabled?: boolean },
  ): Promise<boolean> => {
    const prompt = text.trim();
    if (!bridge || !sessionId || !prompt || running) return false;
    // An unreadable history must not be continued (and
    // overwritten) blind; the banner above the flow explains
    // and offers retry (docs/specs/session-reliability.md). Rich transcripts
    // display and continue whole (§5).
    if (historyError) return false;
    // Tool root: the explicit binding wins; before it lands, the
    // stored attribution is the session's folder.
    const effectiveWorkspace = workspacePath ?? historyWorkspacePath ?? undefined;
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
    const pendingBranch = pendingBranchRef.current?.sessionId === sessionId
      ? pendingBranchRef.current : null;
    if (pendingBranch && effectiveWorkspace !== pendingBranch.path) {
      // Never apply the pick in another folder, and never drop it
      // silently: surface the refusal in the flow and keep the
      // pick pending for a corrected retry.
      setRunState({
        ...initialLocalRunState, status: 'error',
        error: `Cannot switch to branch ${pendingBranch.branch}: `
          + `the session workspace is ${effectiveWorkspace ?? 'not bound'}, `
          + `not the folder the branch was picked in (${pendingBranch.path}). `
          + 'Nothing was sent.',
      });
      return false;
    }
    setRunState({ ...initialLocalRunState, status: 'running' });
    const priorTurns = turnsRef.current;
    // Deterministic sidebar title from the first user message (#3),
    // kept in the local overlay; the server row is never renamed.
    if (!priorTurns.some((turn) => turn.role === 'user')) {
      recordLocalTitle(sessionId, deriveLocalTitle(prompt));
    }
    turnsRef.current = [...priorTurns, {
      role: 'user', content: prompt,
      ...(options?.skillName ? { skillName: options.skillName } : {}),
    }];
    runErrorRef.current = null;
    referenceFailureRef.current = null;
    setReferenceFailure(null);
    try {
      await bridge.localChat({
        requestId,
        prompt,
        // The stored record is the history when one exists (host
        // reads it whole, docs/specs/session-reliability.md §5); the wire copy
        // only seeds a session with no record yet, bounded to the
        // host request limits so long rich sessions still send.
        history: historyExists || historySaveError ? undefined
          : priorTurns.slice(-200).map((turn) => ({
              role: turn.role,
              content: turn.content.slice(0, 200_000),
              ...(turn.skillName ? { skillName: turn.skillName } : {}),
            })),
        sessionId,
        workspace: effectiveWorkspace,
        permissionMode,
        // Explicit pick wins on the local turn; Auto sends nothing so
        // the host's selection/peak routing decides, as before.
        modelId: wireModelId(selectedModelId),
        reasoningEffort,
        worktree: worktree && effectiveWorkspace ? true : undefined,
        // First turn only: with worktree on the host starts the
        // session branch at this tip; with it off the checkout
        // already switched at pick time and this is a no-op guard
        // (dirty refuses). Later turns send nothing so agent-made
        // branches stand.
        branch: pendingBranch
          ? pendingBranch.branch
          : effectiveWorkspace && selectedBranch && !branchAppliedRef.current
            ? selectedBranch : undefined,
        attachments: attachments?.length
          ? attachments.map(({ previewUrl: _preview, ...rest }) => rest)
          : undefined,
        additionalDirectories: additionalDirectories.length
          ? additionalDirectories : undefined,
        skillName: options?.skillName,
        webSearch: options?.webSearch,
        knowledge: options?.knowledge,
        memoryEnabled: options?.memoryEnabled,
      });
      // The bridge resolves on the terminal error event too; only a
      // completed turn counts as sent (issue 12).
      const sent = runErrorRef.current !== requestId;
      const failure = referenceFailureRef.current as {
        requestId: string; referencePath: string; message: string;
      } | null;
      if (!sent && failure?.requestId === requestId) {
        // Aborted before the model ran: the turn never happened.
        turnsRef.current = priorTurns;
      }
      if (sent) {
        // The host now holds the record (saved or pending); later
        // turns send no wire history copy.
        setHistoryExists(true);
        branchAppliedRef.current = true;
        if (pendingBranch) pendingBranchRef.current = null;
      }
      return sent;
    } catch (error) {
      setRunState((previous) => previous.status === 'running'
        ? { ...previous, status: 'error', approvals: [],
            error: error instanceof Error ? error.message : undefined }
        : previous);
      return false;
    }
  }, [additionalDirectories, bridge, historyError, historyExists,
    historySaveError,
    historyWorkspacePath, permissionMode, reasoningEffort, running,
    selectedBranch, selectedModelId, sessionId, workspacePath, worktree]);

  // When a run settles, freeze its assistant message into the flow so
  // the next turn starts from a clean run state.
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

  /** /clear on a local main session: the host clears the stored
   *  messages (session, workspace attribution and metadata stay);
   *  the flow resets only after the host confirms, so a failure
   *  never fakes an empty conversation. */
  const clearConversation = useCallback(async (): Promise<boolean> => {
    if (!sessionId || running) return false;
    if (!bridge?.clearLocalSession) return false;
    const cleared = await bridge.clearLocalSession(sessionId);
    if (!cleared) return false;
    turnsRef.current = [];
    setHistoryTurns([]);
    setTurnMessages([]);
    setRunState(initialLocalRunState);
    setHistoryError(null);
    setHistorySaveError(null);
    runMessageIdRef.current = null;
    settledRef.current = null;
    referenceFailureRef.current = null;
    setReferenceFailure(null);
    return true;
  }, [bridge, running, sessionId]);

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
        feedbackPresent: !!options?.feedback?.trim() }],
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
    return bridge.previewLocalRewind(
      sessionId, workspacePath, target, additionalDirectories);
  }, [additionalDirectories, bridge, sessionId, workspacePath]);

  /** Apply a previewed rewind. A turn target truncates stored history
   * host-side; reload it so the flow, fork marker and model context
   * all agree. A checkpoint target only rolls back that one write. */
  const applyRewind = useCallback(async (
    target: LocalRewindTarget,
  ): Promise<LocalRewindPreview> => {
    if (!bridge?.applyLocalRewind || !sessionId || !workspacePath) {
      throw new Error('Rewind is unavailable for this session.');
    }
    const result = await bridge.applyLocalRewind(
      sessionId, workspacePath, target, additionalDirectories);
    if ('turnIndex' in target && result.conversationTruncated !== false) {
      // Reload by id; a failed reload banners instead of emptying.
      const seq = ++historyLoadSeqRef.current;
      await loadHistoryOnce(sessionId, seq);
      setTurnMessages([]);
      setRunState(initialLocalRunState);
      runMessageIdRef.current = null;
    }
    await refreshRewind(true);
    return result;
  }, [additionalDirectories, bridge, loadHistoryOnce, refreshRewind, sessionId, workspacePath]);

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
    environmentKnown,
    isLocal,
    draftEnvironment,
    setDraftEnvironment,
    bindEnvironment,
    messages,
    /** True while the CLI bridge is reading this session's history. */
    historyReading,
    /** History read finished for the current session (success or explicit
     *  failure). False while the bridge read is still in flight, so callers
     *  never mistake "not read yet" for an empty conversation. */
    historySettled: !sessionId || historyLoadedFor === sessionId,
    historyWorkspacePath,
    historyError,
    historySaveError,
    retryHistory,
    retryHistorySave,
    runState,
    measuredUsage: measuredUsage?.sessionId === sessionId
      ? measuredUsage : null,
    sandboxStatus: runState.sandbox ?? hostSandbox,
    running,
    referenceFailure,
    referenceFailureRef,
    send,
    cancel,
    clearConversation,
    answerApproval: answer,
    worktree,
    setWorktree,
    /** Branch identifier for the folder control / side pane. */
    worktreeBranch: runState.worktree?.branch ?? worktreeBranch,
    /** Branch pill: local + bound git folder, draft or locked. */
    branchPillVisible: branchPillVisible({
      environment,
      workspacePath,
      workspaceIsGit,
    }),
    branches,
    currentBranch,
    selectedBranch,
    setSelectedBranch,
    branchError,
    /** Pill label: a locked worktree session shows its own branch;
     * otherwise the picked (or checked-out) base branch. Undefined
     * only on a detached HEAD with no pick yet. */
    branchPillLabel: (worktree
      ? runState.worktree?.branch ?? worktreeBranch : undefined)
      ?? selectedBranch ?? currentBranch ?? undefined,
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
