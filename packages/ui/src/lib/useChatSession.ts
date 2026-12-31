'use client';

import type { ReasoningEffort } from '@ocean/contracts';
import { useChat } from '@ai-sdk/react';
import { DefaultChatTransport } from 'ai';
import { useRef, useEffect, useMemo, useState, useCallback } from 'react';
import { browserChatTransport, type ChatTransport } from './chat-host';
import { getActivePath, getLatestDescendant } from './message-tree';
import { mergeDisplayMessages } from './display-messages';
import { wireModelId } from './model-selection';
interface UseChatSessionProps {
  transport?: ChatTransport;
  sessionId: string | null;
  initialMessages: any[];
  token: string | null;
  selectedModelId: string;
  reasoningEffort?: ReasoningEffort;
  permissionMode?: string;
  isSearchMode: boolean;
  isKnowledgeMode: boolean;
  onStreamFinished: (id: string) => Promise<void>;
  /** Phase 6 6b：当前 Space（新建会话的 Run 归属） */
  spaceId?: string;
  /** Incognito draft (A5): no session, no history/memory persistence. */
  incognito?: boolean;
}

export function useChatSession({
  sessionId,
  initialMessages,
  token,
  selectedModelId,
  reasoningEffort,
  permissionMode,
  isSearchMode,
  isKnowledgeMode,
  onStreamFinished,
  spaceId, incognito, transport: hostTransport = browserChatTransport
}: UseChatSessionProps) {
  const initializedRef = useRef(false);
  const sessionIdRef = useRef(sessionId);
  const titleGeneratedRef = useRef(false);
  const [isStopped, setIsStopped] = useState(false);

  // ── Tree State ──
  const [fullTree, setFullTree] = useState<any[]>([]); // 存储所有拉取到的原始消息
  const [currentLeafId, setCurrentLeafId] = useState<string | null>(null);

  // Sync ref to ensure async callbacks always have the latest value
  useEffect(() => {
    sessionIdRef.current = sessionId;
  }, [sessionId]);

  // Reset flags when switching sessions
  useEffect(() => {
    titleGeneratedRef.current = false;
    initializedRef.current = false;
    setFullTree([]);
    setData([]);
    setCurrentLeafId(null);
  }, [sessionId]);

  // 1. 根据 fullTree 和 currentLeafId 计算当前活跃路径的线性消息列表
  const activeMessages = useMemo(() => getActivePath(fullTree, currentLeafId), [fullTree, currentLeafId]);

  const [data, setData] = useState<unknown[]>([]);
  const fetchWithAuth = useCallback(
    (input: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      if (token && token !== 'cookie') {
        headers.set('Authorization', `Bearer ${token}`);
      }
      return hostTransport.fetch(input, { ...init, headers });
    },
    [token, hostTransport],
  );
  const transport = useMemo(
    () => new DefaultChatTransport({ api: '/api/chat', fetch: fetchWithAuth }),
    [fetchWithAuth],
  );
  const handleData = useCallback(
    (part: unknown) => setData((previous) => [...previous, part]),
    [],
  );

  const onFinishRef = useRef<any>(null);
  onFinishRef.current = async ({ message }: any) => {
    const sid = sessionIdRef.current;
    if (sid) {
      await onStreamFinished(sid);
      // 清空 SDK 内部的增量消息列表，因为此时它们已经通过 initialMessages -> fullTree -> activeMessages 同步到了 UI
      setMessages([]); 
    }
  };

  const handleFinish = useCallback((...args: any[]) => {
    return onFinishRef.current?.(...args);
  }, []);

  // The SDK resolves sendMessage even when the turn failed (the
  // failure lands in status/error), so success is judged from the
  // SDK error state of this send, never from the promise alone.
  const sendErrorRef = useRef<Error | null>(null);
  const handleError = useCallback((error: Error) => {
    sendErrorRef.current = error;
  }, []);

  const { messages, sendMessage, status, setMessages, stop, error } = useChat({
    id: sessionId ?? 'new',
    transport,
    onFinish: handleFinish,
    onData: handleData,
    onError: handleError,
  });
  const statusRef = useRef(status);
  statusRef.current = status;
  const errorRef = useRef(error);
  errorRef.current = error;

  // 当 SDK 的 messages 发生变化（流式过程中），同步更新到 UI 列表
  // 这里的策略是：在流式过程中，为了避免历史消息重复或 ID 冲突导致的闪烁，
  // 我们在有增量消息时，优先展示增量消息（因为 SDK 的 messages 通常包含了当前对话上下文）
  // 2. 在 idle 且 messages 还有值时，继续展示合并列表。
  const displayMessages = useMemo(() => {
    return mergeDisplayMessages(activeMessages, messages, status);
  }, [status, messages, activeMessages]);

  const isLoading = status === 'streaming' || status === 'submitted';

  // Reset stopped state only when new streaming starts
  const prevIsLoadingRef = useRef(false);
  useEffect(() => {
    if (prevIsLoadingRef.current === false && isLoading) {
      setIsStopped(false);
    }
    prevIsLoadingRef.current = isLoading;
  }, [isLoading]);

  // Sync initialMessages to fullTree
  useEffect(() => {
    if (initialMessages.length > 0) {
      setFullTree(initialMessages);
      
      const sorted = [...initialMessages].sort((a, b) => 
        new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime()
      );
      const latestMessage = sorted[0];

      if (!initializedRef.current || !currentLeafId) {
        initializedRef.current = true;
        titleGeneratedRef.current = true;
        if (latestMessage) {
            setCurrentLeafId(latestMessage.id);
        }
      } else {
        // 如果 initialMessages 发生了实质性更新（通常是流式结束后的 refresh），
        // 且当前 leaf 就在这堆消息中，尝试跟随到最新的叶子
        if (latestMessage && latestMessage.id !== currentLeafId) {
           setCurrentLeafId(latestMessage.id);
        }
      }
    }
  }, [initialMessages]);

  const handleStop = () => {
    setIsStopped(true);
    stop();
  };

  // 🛡️ 加固版发送函数：确保带上最新的 parentId
  const safeSendMessage = useCallback(async (message: any, options: any = {}) => {
    // 发送消息时，明确告知后端当前所在的父节点 ID
    // 如果是编辑，options.body 中通常会有专门的处理；如果是新消息，取当前叶子 ID
    const parentId = options.body && Object.hasOwn(options.body, 'parentId')
      ? options.body.parentId
      : currentLeafId;

    const headers = new Headers(options.headers);
    if (token && token !== 'cookie') {
      headers.set('Authorization', `Bearer ${token}`);
    }

    const { content, ...messageWithoutContent } = message;
    sendErrorRef.current = null;
    await sendMessage({
      ...messageWithoutContent,
      parts: message.parts ?? [{ type: 'text', text: content ?? '' }],
    }, {
      ...options,
      headers: Object.fromEntries(headers.entries()),
      body: {
        ...options.body,
        ...(permissionMode && { interactionMode: permissionMode === 'auto' || permissionMode === 'bypass' ? permissionMode : 'manual' }),
        // Auto sends no modelId so the Gateway routes by peak/off-peak.
        modelId: wireModelId(selectedModelId),
        reasoningEffort,
        search: isSearchMode,
        knowledge: isKnowledgeMode,
        sessionId: incognito ? null : sessionId,
        ...(incognito && { incognito: true }),
        spaceId,
        parentId: incognito ? null : parentId,
      }
    });
    // A failed turn rejects here so every caller (composer draft
    // restore, edit/retry, queue) sees the truth instead of
    // reporting a send that never landed.
    const failure = sendErrorRef.current
      ?? (statusRef.current === 'error' ? errorRef.current : null);
    if (failure) throw failure;
  }, [sendMessage, token, selectedModelId, reasoningEffort, permissionMode, isSearchMode, isKnowledgeMode, sessionId, spaceId, currentLeafId, incognito]);

  /** /clear on a cloud conversation: the SDK message list, the
   *  stored tree and the active leaf all reset together, so the
   *  next send starts a fresh root instead of branching off a
   *  deleted message and cleared history cannot resurface. */
  const clearConversation = useCallback(() => {
    setMessages([]);
    setFullTree([]);
    setCurrentLeafId(null);
    setData([]);
    initializedRef.current = false;
    sendErrorRef.current = null;
  }, [setMessages]);

  // 切换分支
  const switchBranch = useCallback((nodeId: string) => {
    const leafId = getLatestDescendant(fullTree, nodeId);
    if (leafId !== null) setCurrentLeafId(leafId);
  }, [fullTree]);

  return {
    messages: displayMessages,
    fullTree,
    setFullTree,
    sendMessage: safeSendMessage,
    status,
    setMessages,
    stop,
    error,
    isLoading,
    isStopped,
    setIsStopped,
    handleStop,
    sessionIdRef,
    titleGeneratedRef,
    data,
    switchBranch,
    clearConversation,
    currentLeafId,
    setCurrentLeafId
  };
}
