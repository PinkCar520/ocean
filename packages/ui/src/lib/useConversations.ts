/**
 * useConversations — Server-First 对话管理 Hook
 *
 * 架构对齐 DeepSeek / Claude / ChatGPT：
 * - 服务端是唯一真实数据来源（Source of Truth）
 * - 刷新页面时从 GET /api/sessions/:id/messages 完整恢复
 * - 不使用 IndexedDB，无本地状态
 */
import { useEffect, useRef, useState, useCallback } from 'react';
import type { WorkspaceSnapshot } from '@ocean/contracts';
import { api } from './api-client';
import { NEW_SESSION_SPACE_ID, type ConversationSpaceKind } from './space-filter';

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
}

export interface CreateSessionStamps {
  permissionMode?: 'manual' | 'auto' | 'bypass';
  executionEnvironment?: 'local' | 'cloud';
  memoryEnabled?: boolean;
  /** Entry 7 new-session menu kind; the server resolves 'life' to
   * the caller's own Life Space. Default 'work'. */
  spaceKind?: ConversationSpaceKind;
}

interface UseConversationsArgs {
  client?: typeof api;
  token: string | null;
  sessionId: string | null; // URL 中的 :id（当前打开的会话）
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
  /** 当前应用中新对话/删除当前会话后的首页路由 */
  homePath?: string;
}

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
  homePath = '/app',
}: UseConversationsArgs) {
  const [isInitialized, setIsInitialized] = useState(isServerBootstrapped);
  const [conversations, setConversations] = useState<ConversationSummary[]>(initialConversations);
  const [currentMessages, setCurrentMessages] = useState<any[]>(initialMessages);
  const [isLoadingMessages, setIsLoadingMessages] = useState(false);
  // Entry 7: kind chosen in the new-session menu, carried to the
  // first-message session creation. Default work; unified list and
  // space isolation are unchanged.
  const [pendingSpaceKind, setPendingSpaceKind] =
    useState<ConversationSpaceKind>('work');
  const onAuthExpiredRef = useRef(onAuthExpired);
  const onUserProfileRef = useRef(onUserProfile);

  useEffect(() => { onAuthExpiredRef.current = onAuthExpired; }, [onAuthExpired]);
  useEffect(() => { onUserProfileRef.current = onUserProfile; }, [onUserProfile]);

  // ── 初始化：拉取用户信息 + 会话列表 ─────────────────────────────
  useEffect(() => {
    if (isServerBootstrapped) return;
    if (!token) {
      setIsInitialized(true);
      return;
    }

    let active = true;
    const init = async () => {
      // 拉取用户资料
      try {
        const data = await client.get<any>('/api/user/profile');
        if (active && data.success) {
          onUserProfileRef.current(data.profile);
        }
      } catch (err) {
        console.error('[useConversations] Failed to fetch user profile');
      }

      // 拉取会话列表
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

  // ── 刷新会话列表 ──────────────────────────────────────────────
  const refreshConversations = useCallback(async () => {
    try {
      // Unified entry: one list across every space the user belongs to.
      // The server scopes 'all' by membership; isolation stays server-side.
      const data = await client.get<{ success: boolean; data: ConversationSummary[] }>(
        '/api/sessions?spaceId=all',
      );
      if (data.success && Array.isArray(data.data)) {
        setConversations(data.data);
      }
    } catch (err) {
      console.error('[useConversations] Failed to refresh conversations:', err);
    }
  }, [client]);

  // ── 路由变化：拉取当前会话消息（刷新恢复的关键）────────────────
  useEffect(() => {
    if (!sessionId || !token) {
      setCurrentMessages([]);
      return;
    }

    if (hasConsumedServerMessagesRef.current) {
      hasConsumedServerMessagesRef.current = false;
      return;
    }

    // 如果是我们刚刚本地创建的会话，不需要立即清空并拉取导致闪烁，直接复用当前缓存
    if (justCreatedSessionIdRef.current === sessionId) {
      justCreatedSessionIdRef.current = null; // 消费掉标记
      return;
    }

    let active = true;
    const controller = new AbortController();
    const loadMessages = async () => {
      setIsLoadingMessages(true);
      try {
        const data = await client.get<any>(`/api/sessions/${sessionId}/messages`, { signal: controller.signal });
        if (active && data.success && Array.isArray(data.data)) {
          setCurrentMessages(data.data);
        }
      } catch (err) {
        if (!active) return;
        console.error('[useConversations] Error loading messages:', err);
        setCurrentMessages([]);
      } finally {
        if (active) setIsLoadingMessages(false);
      }
    };

    loadMessages();
    return () => { active = false; controller.abort(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId, token, client]);

  // ── 更新页面标题 ──────────────────────────────────────────────
  useEffect(() => {
    if (sessionId) {
      const conv = conversations.find(c => c.id === sessionId);
      document.title = conv ? `Ocean - ${conv.title}` : 'Ocean - AI Assistant';
    } else {
      document.title = `Ocean - ${t('sidebar.new_chat')}`;
    }
  }, [conversations, sessionId, t]);

  // ── 公共操作 ──────────────────────────────────────────────────

  /**
   * 创建新会话 — 服务端创建，返回 sessionId
   */
  const createSession = useCallback(async (
    workspacePath?: string,
    workspaceSnapshot?: WorkspaceSnapshot,
    stamps?: CreateSessionStamps,
  ): Promise<string | null> => {
    const spaceKind = stamps?.spaceKind ?? pendingSpaceKind;
    try {
      const title = t('sidebar.new_chat');
      const data = sessionActions
        ? await sessionActions.create(title, NEW_SESSION_SPACE_ID, workspacePath, workspaceSnapshot, { ...stamps, spaceKind })
        : await client.post<any>('/api/sessions', { channel: 'web', title, spaceId: NEW_SESSION_SPACE_ID, workspacePath, workspaceSnapshot, ...stamps, spaceKind });
      if (data.success && data.data?.id) {
        const newId = data.data.id;
        justCreatedSessionIdRef.current = newId; // 标记刚创建的会话
        
        // 乐观更新：立即添加到列表
        setConversations(prev => [{
          id: newId,
          title: t('sidebar.new_chat'),
          channel: 'web',
          status: 'active',
          // Optimistic marker only; the server row carries the real
          // life-<userId> spaceId and refresh replaces this entry.
          spaceId: spaceKind === 'life' ? 'life-pending' : NEW_SESSION_SPACE_ID,
          workspacePath: workspacePath ?? null,
          workspaceSnapshot: workspaceSnapshot ?? null,
          permissionMode: stamps?.permissionMode ?? null,
          executionEnvironment: stamps?.executionEnvironment ?? null,
          memoryEnabled: stamps?.memoryEnabled ?? null,
          messageCount: 0,
          updatedAt: new Date().toISOString(),
          createdAt: new Date().toISOString(),
        }, ...prev]);
        return newId;
      }
    } catch (err) {
      console.error('[useConversations] Failed to create session:', err);
    }
    return null;
  }, [t, sessionActions, client, pendingSpaceKind]);

  /**
   * 导航到新对话（空白）
   */
  const handleNewChat = useCallback((kind: ConversationSpaceKind = 'work') => {
    setPendingSpaceKind(kind);
    navigate(homePath);
    setCurrentMessages([]);
  }, [homePath, navigate]);

  /**
   * 打开已有会话
   */
  const loadConversation = useCallback((id: string) => {
    navigate(`/chat/${id}`);
  }, [navigate]);

  /**
   * 重命名会话（PATCH，乐观更新）
   */
  const handleRenameChat = useCallback(async (id: string, newTitle: string, reportFailure = false) => {
    // 乐观更新
    setConversations(prev => prev.map(c => c.id === id ? { ...c, title: newTitle } : c));
    try {
      if (sessionActions) await sessionActions.rename(id, newTitle);
      else await client.patch(`/api/sessions/${id}`, { title: newTitle });
    } catch (err) {
      console.error('[useConversations] Rename failed, refreshing:', err);
      await refreshConversations();
      if (reportFailure) throw err;
    }
  }, [refreshConversations, sessionActions, client]);

  const updateConversationMetadata = useCallback(async (
    id: string,
    metadata: Pick<ConversationSummary, 'pinned' | 'projectId'>,
  ) => {
    await client.patch(`/api/sessions/${encodeURIComponent(id)}`, metadata);
    setConversations(previous => previous.map(chat => chat.id === id ? { ...chat, ...metadata } : chat));
  }, [client]);

  const deleteConversation = useCallback(async (id: string) => {
    if (sessionActions) await sessionActions.delete(id);
    else await client.delete(`/api/sessions/${encodeURIComponent(id)}`);
    setConversations(previous => previous.filter(chat => chat.id !== id));
    if (sessionId === id) navigate(homePath);
  }, [homePath, navigate, sessionActions, sessionId, client]);

  /**
   * 删除会话（DELETE，乐观更新）
   */
  const handleDeleteConversations = useCallback(async (ids: string[]) => {
    setConversations(prev => prev.filter(c => !ids.includes(c.id)));
    await Promise.allSettled(
      ids.map(id => sessionActions ? sessionActions.delete(id) : client.delete(`/api/sessions/${id}`))
    );
    // 若当前打开的会话被删除，返回首页
    if (sessionId && ids.includes(sessionId)) {
      navigate(homePath);
    }
  }, [homePath, sessionId, navigate, sessionActions, client]);

  /**
   * 流完成后刷新侧边栏（获取服务端写入的最新标题/消息数）
   */
  const onStreamFinished = useCallback(async (newSessionId: string) => {
    await refreshConversations();
    
    // 如果是新创建的会话（原来没 sessionId），标记它以避免 navigate 时触发 useEffect 拉取导致状态抖动
    if (newSessionId && !sessionId) {
        justCreatedSessionIdRef.current = newSessionId;
    }

    // 如果是当前正在查看的会话，刷新消息列表以同步服务端状态（如 parentId, ids 等）
    if (newSessionId === sessionId || (!sessionId && newSessionId)) {
        try {
            const data = await client.get<any>(`/api/sessions/${newSessionId}/messages`);
            if (data.success && Array.isArray(data.data)) {
                setCurrentMessages(data.data);
            }
        } catch (err) {
            console.error('[useConversations] Error refreshing messages after stream:', err);
        }
    }

    // 导航到该会话的 URL（若当前不是）
    if (newSessionId && !sessionId) {
      navigate(`/chat/${newSessionId}`, { replace: true });
    }
  }, [refreshConversations, sessionId, navigate, client]);

  return {
    isInitialized,
    conversations,
    currentMessages,
    isLoadingMessages,
    createSession,
    handleNewChat,
    pendingSpaceKind,
    loadConversation,
    handleRenameChat,
    updateConversationMetadata,
    deleteConversation,
    handleDeleteConversations,
    onStreamFinished,
    refreshConversations,
  };
}
