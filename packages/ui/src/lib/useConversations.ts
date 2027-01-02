/**
 * useConversations — conversation list + history hook.
 *
 * Server rows and the local session scan merge into one list
 * (docs/specs/session-reliability.md): a shared id shows the server row, a local-only
 * session joins the same list, archived rows split into their own
 * list. One side failing never empties the other; failures surface
 * as banner state with retry. Archive/delete dual-write server +
 * local file; delete is optimistic with positional rollback.
 */
import { useEffect, useRef, useState, useCallback } from 'react';
import type { WorkspaceSnapshot } from '@ocean/contracts';
import { api } from './api-client';
import { NEW_SESSION_SPACE_ID } from './space-filter';
import {
  loadLocalTitles, type LocalSessionBridge,
} from './local-session';
import {
  cloudSessionGate,
  downloadMarkdownExport,
  mergeConversationLists,
  mergeSearchHits,
  removeRows,
  rollbackRows,
  type ConversationSearchHit,
  type FailedSide,
  type SessionActionError,
  type SessionListError,
} from './session-reliability';
import { attentionStore, draftStorageKey } from './notification-reliability';

export interface ConversationSummary {
  id: string;
  title: string;
  channel: string;
  status: string;
  spaceId?: string;
  workspacePath?: string | null;
  workspaceSnapshot?: WorkspaceSnapshot | null;
  messageCount: number;
  updatedAt: string;
  createdAt: string;
  pinned?: boolean;
  projectId?: string | null;
  /** Synced local CLI session state; null/absent for other sources. */
  cliSync?: { enabled: boolean; syncedAt?: string | null } | null;
  /** Mode stamped on the session row (#2); null = unstamped legacy row. */
  permissionMode?: 'manual' | 'auto' | 'bypass' | null;
  /** Server execution mark (#3); 'local' = Desktop-only, no sidebar badge. */
  executionEnvironment?: 'local' | 'cloud' | null;
  /** Per-session memory switch (A5); null/absent = follow global. */
  memoryEnabled?: boolean | null;
  /** docs/specs/session-reliability.md merge source: 'local' rows exist only on this machine. */
  source?: 'server' | 'local';
  /** Local archive stamp; server rows mark via status instead. */
  archivedAt?: string | null;
}

export interface CreateSessionStamps {
  permissionMode?: 'manual' | 'auto' | 'bypass';
  executionEnvironment?: 'local' | 'cloud';
  memoryEnabled?: boolean;
  /** Cloud repository picked on the draft; bound atomically at create. */
  repositoryId?: string;
  /** Draft binding branch; omitted means the repository default. */
  bindingBranch?: string;
}

export type LocalSessionsBridge = Pick<
  LocalSessionBridge,
  | 'listLocalSessions'
  | 'searchLocalSessions'
  | 'setLocalSessionArchived'
  | 'deleteLocalSession'
  | 'renameLocalSession'
  | 'setLocalSessionPinned'
  | 'exportLocalSession'
>;

export interface ConversationSearchResult {
  hits: ConversationSearchHit[];
  serverFailed: boolean;
  localFailed: boolean;
  localUnreadableCount: number;
  sideUnreadableCount: number;
  /** Either side, or the merge cap, cut the result set. */
  truncated: boolean;
}

interface UseConversationsArgs {
  client?: typeof api;
  token: string | null;
  sessionId: string | null;
  navigate: (to: string, options?: { replace?: boolean }) => void;
  onAuthExpired: () => void;
  onUserProfile: (user: any) => void;
  t: (key: string, options?: any) => string;
  initialConversations?: ConversationSummary[];
  initialMessages?: any[];
  isServerBootstrapped?: boolean;
  sessionActions?: {
    create: (
      title: string,
      spaceId?: string,
      workspacePath?: string,
      workspaceSnapshot?: WorkspaceSnapshot,
      stamps?: CreateSessionStamps,
    ) => Promise<any>;
    rename: (id: string, title: string) => Promise<any>;
    delete: (id: string) => Promise<any>;
  };
  /** Desktop local session bridge (docs/specs/session-reliability.md); absent on Web. */
  localSessions?: LocalSessionsBridge;
  homePath?: string;
}

const isNotFound = (error: unknown): boolean =>
  Boolean(error) && typeof error === 'object'
  && (error as { status?: unknown }).status === 404;

export function useConversations({
  client = api,
  token,
  sessionId,
  navigate,
  onAuthExpired,
  onUserProfile,
  t,
  initialConversations = [],
  initialMessages = [],
  isServerBootstrapped = false,
  sessionActions,
  localSessions,
  homePath = '/app',
}: UseConversationsArgs) {
  const [isInitialized, setIsInitialized] = useState(isServerBootstrapped);
  const [conversations, setConversations] = useState<ConversationSummary[]>(
    () => initialConversations.filter((row) => row.status !== 'archived'),
  );
  const [archivedConversations, setArchivedConversations] =
    useState<ConversationSummary[]>(
      () => initialConversations.filter((row) => row.status === 'archived'),
    );
  const [listError, setListError] = useState<SessionListError | null>(null);
  const [actionError, setActionError] =
    useState<SessionActionError | null>(null);
  const [currentMessages, setCurrentMessages] = useState<any[]>(initialMessages);
  const [isLoadingMessages, setIsLoadingMessages] = useState(false);
  const [messagesError, setMessagesError] = useState(false);
  const [messagesReload, setMessagesReload] = useState(0);
  const onAuthExpiredRef = useRef(onAuthExpired);
  const onUserProfileRef = useRef(onUserProfile);
  const localSessionsRef = useRef(localSessions);
  localSessionsRef.current = localSessions;
  const serverRowsRef = useRef<ConversationSummary[]>(initialConversations);
  const localRowsRef = useRef<
    Awaited<ReturnType<NonNullable<LocalSessionsBridge['listLocalSessions']>>>['sessions']
  >([]);
  const retryActionRef = useRef<(() => Promise<void>) | null>(null);
  // Local scan state for the source gate (docs/specs/session-reliability.md §6):
  // 'absent' on Web, otherwise pending until a scan lands.
  const [localScan, setLocalScan] = useState<
    'absent' | 'pending' | 'ok' | 'failed'
  >(() => (localSessions?.listLocalSessions ? 'pending' : 'absent'));
  const refreshSeqRef = useRef(0);

  useEffect(() => { onAuthExpiredRef.current = onAuthExpired; }, [onAuthExpired]);
  useEffect(() => { onUserProfileRef.current = onUserProfile; }, [onUserProfile]);

  const applyMerge = useCallback(() => {
    // One title source (§3): the local auto-title overlay enters
    // the merged rows here, so sidebar and header agree.
    const merged = mergeConversationLists(
      serverRowsRef.current,
      localRowsRef.current,
      loadLocalTitles(),
    );
    setConversations(merged.active);
    setArchivedConversations(merged.archived);
  }, []);

  const reportActionError = useCallback((
    error: SessionActionError,
    retry: () => Promise<void>,
  ) => {
    retryActionRef.current = retry;
    setActionError(error);
  }, []);

  const retryAction = useCallback(async () => {
    const retry = retryActionRef.current;
    if (!retry) return;
    retryActionRef.current = null;
    setActionError(null);
    await retry();
  }, []);

  // ── List refresh: server + local, either side may fail ──────────
  const listErrorRef = useRef<SessionListError>({
    serverFailed: false, localFailed: false,
    localUnreadableCount: 0, sideUnreadableCount: 0,
    unreadableFiles: [],
  });
  const applyListError = useCallback(() => {
    const error = listErrorRef.current;
    setListError(error.serverFailed || error.localFailed
        || error.localUnreadableCount > 0
        || error.sideUnreadableCount > 0
      ? { ...error }
      : null);
  }, []);
  const localScanRef = useRef(localScan);
  const setScan = useCallback((scan: typeof localScan) => {
    localScanRef.current = scan;
    setLocalScan(scan);
  }, []);
  const refreshConversations = useCallback(async () => {
    // Sequence guard (docs/specs/session-reliability.md): overlapping refreshes apply in
    // start order, so a slow older read never overwrites a
    // newer list or resurrects a cleared failure banner. Each
    // side applies as it lands (§6): a host still starting must
    // not hold back the server list, and vice versa.
    const seq = ++refreshSeqRef.current;
    const local = localSessionsRef.current;
    if (local?.listLocalSessions) setScan('pending');
    const serverSide = client.get<{
      success: boolean; data: ConversationSummary[];
    }>('/api/sessions?spaceId=all&includeArchived=1')
      .then((value) => {
        if (refreshSeqRef.current !== seq) return;
        if (value.success && Array.isArray(value.data)) {
          serverRowsRef.current = value.data;
          listErrorRef.current.serverFailed = false;
        } else {
          listErrorRef.current.serverFailed = true;
          console.error(
            '[useConversations] Failed to refresh server conversations:',
            'bad payload',
          );
        }
        applyMerge();
        applyListError();
      })
      .catch((reason: unknown) => {
        if (refreshSeqRef.current !== seq) return;
        listErrorRef.current.serverFailed = true;
        console.error(
          '[useConversations] Failed to refresh server conversations:',
          reason,
        );
        applyMerge();
        applyListError();
      });
    const localSide = (local?.listLocalSessions
      ? local.listLocalSessions()
      : Promise.resolve(null))
      .then((value) => {
        if (refreshSeqRef.current !== seq) return;
        if (value) {
          setScan('ok');
          localRowsRef.current = value.sessions;
          listErrorRef.current.localFailed = false;
          listErrorRef.current.localUnreadableCount =
            value.unreadableCount;
          listErrorRef.current.sideUnreadableCount =
            value.sideUnreadableCount ?? 0;
          listErrorRef.current.unreadableFiles =
            value.unreadableFiles ?? [];
        } else {
          setScan('absent');
        }
        applyMerge();
        applyListError();
      })
      .catch((reason: unknown) => {
        if (refreshSeqRef.current !== seq) return;
        listErrorRef.current.localFailed = true;
        setScan('failed');
        console.error(
          '[useConversations] Failed to scan local sessions:',
          reason,
        );
        applyMerge();
        applyListError();
      });
    await Promise.allSettled([serverSide, localSide]);
  }, [applyListError, applyMerge, client, setScan]);

  useEffect(() => {
    if (isServerBootstrapped) {
      // Still merge the local scan into the bootstrapped list.
      void refreshConversations();
      return;
    }
    if (!token) {
      setIsInitialized(true);
      return;
    }
    let active = true;
    const init = async () => {
      try {
        const data = await client.get<any>('/api/user/profile');
        if (active && data.success) {
          onUserProfileRef.current(data.profile);
        }
      } catch {
        console.error('[useConversations] Failed to fetch user profile');
      }
      if (!active) return;
      await refreshConversations();
      if (active) setIsInitialized(true);
    };
    init();
    return () => { active = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, isServerBootstrapped, client]);

  const justCreatedSessionIdRef = useRef<string | null>(null);
  const hasConsumedServerMessagesRef = useRef(
    isServerBootstrapped && Boolean(sessionId) && initialMessages.length > 0,
  );

  const fetchedMessagesKeyRef = useRef<string | null>(null);
  const gateFor = useCallback((id: string) => cloudSessionGate({
    hasServerRow: serverRowsRef.current.some((row) => row.id === id),
    hasLocalRow: localRowsRef.current.some((row) => row.id === id),
    localScan: localScanRef.current,
  }), [localScan]);

  // ── Current session messages (refresh recovery) ─────────────────
  // Messages belong to the session they were read for. Switching must not
  // render the previous conversation's turns under the new header, and the
  // new session's not-yet-read history is not an empty conversation (that
  // flashes the new-chat welcome surface). Resetting during render keeps the
  // first committed frame of the new session in its loading state, and the
  // dropped fetch key lets the effect below read that session again.
  const [messagesSessionId, setMessagesSessionId] = useState<string | null>(sessionId);
  if (messagesSessionId !== sessionId) {
    setMessagesSessionId(sessionId);
    setCurrentMessages([]);
    setIsLoadingMessages(Boolean(sessionId));
    fetchedMessagesKeyRef.current = null;
  }
  useEffect(() => {
    if (!sessionId || !token) {
      setCurrentMessages([]);
      setMessagesError(false);
      setIsLoadingMessages(false);
      return;
    }
    if (hasConsumedServerMessagesRef.current) {
      hasConsumedServerMessagesRef.current = false;
      setIsLoadingMessages(false);
      return;
    }
    if (justCreatedSessionIdRef.current === sessionId) {
      justCreatedSessionIdRef.current = null;
      setIsLoadingMessages(false);
      return;
    }
    // Source gate (§6): a local-only session never reads server
    // messages; an unknown source waits for the local scan
    // instead of guessing cloud and 404ing.
    const gate = gateFor(sessionId);
    if (gate === 'local') {
      setCurrentMessages([]);
      setMessagesError(false);
      setIsLoadingMessages(false);
      return;
    }
    if (gate === 'wait') {
      setIsLoadingMessages(true);
      return;
    }
    // List refreshes re-run this effect for the gate; the same
    // session+reload fetch must not repeat or double-pull with
    // onStreamFinished.
    const fetchKey = `${sessionId}:${messagesReload}`;
    if (fetchedMessagesKeyRef.current === fetchKey) return;
    fetchedMessagesKeyRef.current = fetchKey;
    let active = true;
    const controller = new AbortController();
    const loadMessages = async () => {
      setIsLoadingMessages(true);
      try {
        const data = await client.get<any>(
          `/api/sessions/${sessionId}/messages`,
          { signal: controller.signal },
        );
        if (!active) return;
        if (data.success && Array.isArray(data.data)) {
          setCurrentMessages(data.data);
          setMessagesError(false);
        } else {
          setMessagesError(true);
        }
      } catch (err) {
        if (!active) return;
        // Failure is explicit (docs/specs/session-reliability.md): keep what is shown, banner +
        // retry instead of an empty history.
        console.error('[useConversations] Error loading messages:', err);
        setMessagesError(true);
      } finally {
        if (active) setIsLoadingMessages(false);
      }
    };
    loadMessages();
    return () => { active = false; controller.abort(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId, token, client, messagesReload, gateFor, conversations, archivedConversations]);

  const retryMessages = useCallback(() => {
    setMessagesReload((count) => count + 1);
  }, []);

  useEffect(() => {
    if (sessionId) {
      const conv = [...conversations, ...archivedConversations]
        .find((c) => c.id === sessionId);
      document.title = conv ? `Ocean - ${conv.title}` : 'Ocean - AI Assistant';
    } else {
      document.title = `Ocean - ${t('sidebar.new_chat')}`;
    }
  }, [archivedConversations, conversations, sessionId, t]);

  const findRow = useCallback(
    (id: string): ConversationSummary | undefined =>
      [...conversations, ...archivedConversations]
        .find((row) => row.id === id),
    [archivedConversations, conversations],
  );

  const createSession = useCallback(async (
    workspacePath?: string,
    workspaceSnapshot?: WorkspaceSnapshot,
    stamps?: CreateSessionStamps,
  ): Promise<string | null> => {
    try {
      const title = t('sidebar.new_chat');
      const data = sessionActions
        ? await sessionActions.create(title, NEW_SESSION_SPACE_ID, workspacePath, workspaceSnapshot, stamps)
        : await client.post<any>('/api/sessions', { channel: 'web', title, spaceId: NEW_SESSION_SPACE_ID, workspacePath, workspaceSnapshot, ...stamps });
      if (data.success && data.data?.id) {
        const newId = data.data.id;
        justCreatedSessionIdRef.current = newId;
        serverRowsRef.current = [{
          id: newId,
          title: t('sidebar.new_chat'),
          channel: 'web',
          status: 'active',
          spaceId: NEW_SESSION_SPACE_ID,
          workspacePath: workspacePath ?? null,
          workspaceSnapshot: workspaceSnapshot ?? null,
          permissionMode: stamps?.permissionMode ?? null,
          executionEnvironment: stamps?.executionEnvironment ?? null,
          memoryEnabled: stamps?.memoryEnabled ?? null,
          messageCount: 0,
          updatedAt: new Date().toISOString(),
          createdAt: new Date().toISOString(),
        }, ...serverRowsRef.current.filter((row) => row.id !== newId)];
        applyMerge();
        return newId;
      }
    } catch (err) {
      console.error('[useConversations] Failed to create session:', err);
    }
    return null;
  }, [applyMerge, t, sessionActions, client]);

  const handleNewChat = useCallback(() => {
    navigate(homePath);
    setCurrentMessages([]);
    setMessagesError(false);
  }, [homePath, navigate]);

  const loadConversation = useCallback((id: string) => {
    navigate(`/chat/${id}`);
  }, [navigate]);

  const handleRenameChat = useCallback(async (
    id: string,
    newTitle: string,
    reportFailure = false,
  ) => {
    const row = findRow(id);
    const previousTitle = row?.title;
    const applyTitle = (title: string) => {
      serverRowsRef.current = serverRowsRef.current.map(
        (item) => item.id === id ? { ...item, title } : item,
      );
      localRowsRef.current = localRowsRef.current.map(
        (item) => item.id === id ? { ...item, title } : item,
      );
      applyMerge();
    };
    applyTitle(newTitle);
    const failedSides: FailedSide[] = [];
    const local = localSessionsRef.current;
    if (row?.source !== 'local') {
      try {
        if (sessionActions) await sessionActions.rename(id, newTitle);
        else await client.patch(`/api/sessions/${encodeURIComponent(id)}`, { title: newTitle });
      } catch {
        failedSides.push('server');
      }
    }
    if (local?.renameLocalSession
        && (row?.source === 'local' || row?.executionEnvironment === 'local')) {
      try {
        await local.renameLocalSession(id, newTitle);
      } catch {
        failedSides.push('local');
      }
    } else if (row?.source === 'local') {
      failedSides.push('local');
    }
    if (failedSides.length) {
      if (previousTitle !== undefined) applyTitle(previousTitle);
      reportActionError(
        { kind: 'rename', failedSides },
        () => handleRenameChat(id, newTitle, reportFailure),
      );
      if (reportFailure) {
        throw new Error('Rename failed; see the session list banner.');
      }
    }
  }, [applyMerge, client, findRow, reportActionError, sessionActions]);

  const updateConversationMetadata = useCallback(async (
    id: string,
    metadata: Pick<ConversationSummary, 'pinned' | 'projectId'>,
  ) => {
    const row = findRow(id);
    const local = localSessionsRef.current;
    const kind = metadata.pinned !== undefined ? 'pin' as const
      : 'project' as const;
    // Failure banners with the failed side and retry (docs/specs/session-reliability.md);
    // state only moves after the write lands, so nothing to undo.
    try {
      if (row?.source === 'local') {
        if (metadata.projectId !== undefined) {
          throw new Error('A local-only session cannot join a project.');
        }
        if (metadata.pinned !== undefined) {
          if (!local?.setLocalSessionPinned) {
            throw new Error('Local session storage unavailable.');
          }
          await local.setLocalSessionPinned(id, metadata.pinned);
          localRowsRef.current = localRowsRef.current.map(
            (item) => item.id === id ? { ...item, pinned: metadata.pinned! } : item,
          );
          applyMerge();
        }
        return;
      }
      await client.patch(`/api/sessions/${encodeURIComponent(id)}`, metadata);
      serverRowsRef.current = serverRowsRef.current.map(
        (item) => item.id === id ? { ...item, ...metadata } : item,
      );
      applyMerge();
    } catch (error) {
      reportActionError(
        {
          kind,
          failedSides: [row?.source === 'local' ? 'local' : 'server'],
        },
        async () => { await updateConversationMetadata(id, metadata); },
      );
      throw error;
    }
  }, [applyMerge, client, findRow, reportActionError]);

  /** Archive or restore with server + local dual write (docs/specs/session-reliability.md).
   * State moves only after both sides land; a partial failure
   * banners the failed side and retries idempotently. */
  const setConversationArchived = useCallback(async (
    id: string,
    archived: boolean,
  ): Promise<boolean> => {
    const row = findRow(id);
    const local = localSessionsRef.current;
    const failedSides: FailedSide[] = [];
    if (row?.source !== 'local') {
      try {
        await client.patch(`/api/sessions/${encodeURIComponent(id)}`, {
          status: archived ? 'archived' : 'active',
        });
      } catch {
        failedSides.push('server');
      }
    }
    if (local?.setLocalSessionArchived) {
      try {
        await local.setLocalSessionArchived(id, archived);
      } catch {
        failedSides.push('local');
      }
    } else if (row?.source === 'local') {
      failedSides.push('local');
    }
    if (failedSides.length) {
      reportActionError(
        { kind: archived ? 'archive' : 'restore', failedSides },
        async () => { await setConversationArchived(id, archived); },
      );
      return false;
    }
    serverRowsRef.current = serverRowsRef.current.map(
      (item) => item.id === id
        ? { ...item, status: archived ? 'archived' : 'active' }
        : item,
    );
    localRowsRef.current = localRowsRef.current.map(
      (item) => item.id === id
        ? { ...item, archivedAt: archived ? new Date().toISOString() : null }
        : item,
    );
    applyMerge();
    if (archived && sessionId === id) navigate(homePath);
    return true;
  }, [applyMerge, client, findRow, homePath, navigate, reportActionError, sessionId]);

  const archiveConversation = useCallback(
    (id: string) => setConversationArchived(id, true),
    [setConversationArchived],
  );
  const restoreConversation = useCallback(
    (id: string) => setConversationArchived(id, false),
    [setConversationArchived],
  );

  /** Optimistic delete with positional rollback (docs/specs/session-reliability.md): only the
   * failed items return, and the open session leaves only when its
   * own delete succeeded. */
  const handleDeleteConversations = useCallback(async (
    ids: string[],
  ): Promise<{ deleted: string[]; failed: string[] }> => {
    const uniqueIds = [...new Set(ids)];
    const idSet = new Set(uniqueIds);
    const removedActive = removeRows(conversations, idSet);
    const removedArchived = removeRows(archivedConversations, idSet);
    setConversations(removedActive.next);
    setArchivedConversations(removedArchived.next);
    const local = localSessionsRef.current;
    const results = await Promise.all(uniqueIds.map(async (id) => {
      const row = findRow(id);
      const failedSides: FailedSide[] = [];
      if (row?.source !== 'local') {
        try {
          if (sessionActions) await sessionActions.delete(id);
          else await client.delete(`/api/sessions/${encodeURIComponent(id)}`);
        } catch (error) {
          // Already gone server-side counts as deleted, so a retry
          // after a partial dual-write failure can finish the job.
          if (!isNotFound(error)) failedSides.push('server');
        }
      }
      if (local?.deleteLocalSession) {
        try {
          await local.deleteLocalSession(id);
        } catch {
          failedSides.push('local');
        }
      } else if (row?.source === 'local') {
        failedSides.push('local');
      }
      return { id, failedSides };
    }));
    const deleted = results
      .filter((result) => result.failedSides.length === 0)
      .map((result) => result.id);
    const failed = results
      .filter((result) => result.failedSides.length > 0)
      .map((result) => result.id);
    if (deleted.length) {
      // Deleted sessions leave no badge, dot or draft behind.
      for (const id of deleted) {
        attentionStore.clear(id);
        try { localStorage.removeItem(draftStorageKey(id)); } catch { /* ignore */ }
      }
      const deletedSet = new Set(deleted);
      serverRowsRef.current = serverRowsRef.current
        .filter((row) => !deletedSet.has(row.id));
      localRowsRef.current = localRowsRef.current
        .filter((row) => !deletedSet.has(row.id));
    }
    if (failed.length) {
      const failedSet = new Set(failed);
      setConversations((previous) =>
        rollbackRows(previous, removedActive.removed, failedSet));
      setArchivedConversations((previous) =>
        rollbackRows(previous, removedArchived.removed, failedSet));
      const failedSides = [...new Set(
        results.flatMap((result) => result.failedSides),
      )];
      reportActionError(
        { kind: 'delete', failedSides },
        async () => { await handleDeleteConversations(failed); },
      );
    }
    if (sessionId && deleted.includes(sessionId)) {
      navigate(homePath);
    }
    return { deleted, failed };
  }, [
    archivedConversations, client, conversations, findRow, homePath,
    navigate, reportActionError, sessionActions, sessionId,
  ]);

  const deleteConversation = useCallback(async (id: string) => {
    const { failed } = await handleDeleteConversations([id]);
    if (failed.length) {
      throw new Error('Delete failed; see the session list banner.');
    }
  }, [handleDeleteConversations]);

  /** Title + body search, server and local merged (docs/specs/session-reliability.md). One side
   * failing still returns the other side, marked incomplete. */
  const searchConversations = useCallback(async (
    query: string,
  ): Promise<ConversationSearchResult> => {
    const needle = query.trim();
    if (!needle) {
      return {
        hits: [], serverFailed: false, localFailed: false,
        localUnreadableCount: 0, sideUnreadableCount: 0,
        truncated: false,
      };
    }
    const local = localSessionsRef.current;
    const [serverResult, localResult] = await Promise.allSettled([
      client.get<{
        success: boolean;
        data: { hits: ConversationSearchHit[]; truncated: boolean };
      }>(
        `/api/sessions/search?spaceId=all&q=${encodeURIComponent(needle)}`,
      ),
      local?.searchLocalSessions
        ? local.searchLocalSessions(needle)
        : Promise.resolve(null),
    ]);
    const serverData = serverResult.status === 'fulfilled'
        && serverResult.value.success
        && Array.isArray(serverResult.value.data?.hits)
      ? serverResult.value.data
      : null;
    const localHits = localResult.status === 'fulfilled'
      ? localResult.value
      : undefined;
    const merged = mergeSearchHits(
      serverData?.hits ?? [],
      localHits?.hits ?? [],
      Boolean(serverData?.truncated || localHits?.truncated),
    );
    return {
      hits: merged.hits,
      serverFailed: serverData === null,
      localFailed: localResult.status === 'rejected',
      localUnreadableCount: localHits?.unreadableCount ?? 0,
      sideUnreadableCount: localHits?.sideUnreadableCount ?? 0,
      truncated: merged.truncated,
    };
  }, [client]);

  /** Single-session Markdown export (docs/specs/session-reliability.md); failure banners the
   * side that actually failed and never downloads an empty file. */
  const exportConversation = useCallback(async (
    id: string,
  ): Promise<boolean> => {
    const row = findRow(id);
    const local = localSessionsRef.current;
    // Local turns live in the local file even when a server row
    // exists; only a missing local file falls back to the server.
    const preferLocal = row?.source === 'local'
      || row?.executionEnvironment === 'local';
    let attemptedSide: FailedSide = preferLocal ? 'local' : 'server';
    const exportFromServer = async () => {
      attemptedSide = 'server';
      const data = await client.get<{
        success: boolean;
        data: { filename: string; markdown: string };
      }>(`/api/sessions/${encodeURIComponent(id)}/export`);
      if (!data.success || !data.data?.markdown) {
        throw new Error('Export returned no content.');
      }
      return data.data;
    };
    try {
      let exported: { filename: string; markdown: string };
      if (preferLocal) {
        if (!local?.exportLocalSession) {
          throw new Error('Local session storage unavailable.');
        }
        try {
          exported = await local.exportLocalSession(id);
        } catch (error) {
          const message = error instanceof Error ? error.message : '';
          if (row?.source === 'local'
              || !/ENOENT|no such file/i.test(message)) {
            throw error;
          }
          exported = await exportFromServer();
        }
      } else {
        exported = await exportFromServer();
      }
      downloadMarkdownExport(exported);
      return true;
    } catch (error) {
      console.error('[useConversations] Export failed:', error);
      reportActionError(
        { kind: 'export', failedSides: [attemptedSide] },
        async () => { await exportConversation(id); },
      );
      return false;
    }
  }, [client, findRow, reportActionError]);

  const onStreamFinished = useCallback(async (newSessionId: string) => {
    await refreshConversations();
    if (newSessionId && !sessionId) {
      justCreatedSessionIdRef.current = newSessionId;
    }
    if ((newSessionId === sessionId || (!sessionId && newSessionId))
        && gateFor(newSessionId) === 'fetch') {
      try {
        const data = await client.get<any>(
          `/api/sessions/${newSessionId}/messages`,
        );
        if (data.success && Array.isArray(data.data)) {
          setCurrentMessages(data.data);
          setMessagesError(false);
        }
      } catch (err) {
        console.error(
          '[useConversations] Error refreshing messages after stream:',
          err,
        );
        setMessagesError(true);
      }
    }
    if (newSessionId && !sessionId) {
      navigate(`/chat/${newSessionId}`, { replace: true });
    }
  }, [refreshConversations, sessionId, navigate, client, gateFor]);

  return {
    isInitialized,
    conversations,
    archivedConversations,
    listError,
    actionError,
    retryAction,
    currentMessages,
    isLoadingMessages,
    messagesError,
    retryMessages,
    createSession,
    handleNewChat,
    loadConversation,
    handleRenameChat,
    updateConversationMetadata,
    archiveConversation,
    restoreConversation,
    exportConversation,
    searchConversations,
    deleteConversation,
    handleDeleteConversations,
    onStreamFinished,
    refreshConversations,
  };
}
