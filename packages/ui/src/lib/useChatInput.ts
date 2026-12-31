'use client';

import type { ReasoningEffort } from '@ocean/contracts';
import type { WorkspaceSnapshot } from '@ocean/contracts';
import { useState, useCallback, useRef, useEffect } from 'react';
import { api } from './api-client';
import { wireModelId } from './model-selection';

export interface PendingAttachment {
  id: string;
  /** Server attachment record id (owner-bound at upload); the local
   *  `id` above only keys the pending list. */
  attachmentId?: string;
  file?: File;
  name: string;
  contentType: string;
  url?: string;
  isUploading: boolean;
  /** Entry 7 local mode: bytes stay on this machine and ride the
   *  local model request; never uploaded to the Gateway. */
  localDataBase64?: string;
  /** Entry 7 @ reference: "<rootIndex>:<relative path>" the host
   *  reads confined to the session roots at send time. */
  referencePath?: string;
  sizeBytes?: number;
}

interface UseChatInputProps {
  client?: typeof api;
  sendMessage: (message: any, options?: any) => Promise<void>;
  createSession: (
    workspacePath?: string,
    workspaceSnapshot?: WorkspaceSnapshot,
  ) => Promise<string | null>;
  workspacePath?: string;
  onSessionCreated?: (id: string) => void;
  token: string | null;
  selectedModelId: string;
  reasoningEffort?: ReasoningEffort;
  isSearchMode: boolean;
  isKnowledgeMode: boolean;
  navigate: (path: string, options?: any) => void;
  sessionIdRef: React.MutableRefObject<string | null>;
  setIsLocalThinking: (val: boolean) => void;
  userScrolledUpRef: React.MutableRefObject<boolean>;
  isLoading: boolean;
  /** Overwrite-style generative-UI context (ui/update-model-context),
   * consumed once and attached to the next outgoing message. */
  consumePendingUiContext?: () => string | null;
  /** Incognito draft (A5): send without creating a session row. */
  incognito?: boolean;
  /** Entry 7: local environment keeps attachment bytes on-device. */
  localAttachments?: boolean;
}

export function useChatInput({
  sendMessage,
  createSession,
  onSessionCreated,
  workspacePath,
  token,
  selectedModelId,
  reasoningEffort,
  isSearchMode,
  isKnowledgeMode,
  navigate,
  sessionIdRef,
  setIsLocalThinking,
  userScrolledUpRef,
  isLoading, client = api, consumePendingUiContext, incognito,
  localAttachments
}: UseChatInputProps) {
  const [localInput, setLocalInput] = useState('');
  const [selectedSkill, setSelectedSkill] = useState<{ name: string; provider: string; desc?: string; icon?: any } | null>(null);
  const [attachments, setAttachments] = useState<PendingAttachment[]>([]);
  const [ghostText, setGhostText] = useState<string>('');
  const [isPredicting, setIsPredicting] = useState<boolean>(false);
  const textAreaRef = useRef<HTMLTextAreaElement>(null);
  const autocompleteLastReqRef = useRef<number>(0);

  // 输入草稿持久化（sessionStorage：刷新不丢失，关标签页即清理）
  useEffect(() => {
    try {
      const saved = sessionStorage.getItem('ocean_draft_input');
      if (saved) setLocalInput(saved);
    } catch { /* Storage may be unavailable in restricted hosts. */ }
  }, []);
  useEffect(() => {
    try {
      sessionStorage.setItem('ocean_draft_input', localInput);
    } catch {
      /* 不可用时静默 */
    }
  }, [localInput]);

  useEffect(() => {
    try {
      const trySkill = localStorage.getItem('ocean_try_skill_name');
      if (trySkill) {
        setSelectedSkill({ name: trySkill, provider: 'ocean' });
        localStorage.removeItem('ocean_try_skill_name');
      }
    } catch { /* Storage may be unavailable in restricted hosts. */ }
  }, []);

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    setIsPredicting(false);
    setGhostText('');
    const trimmed = localInput.trim();
    if (!trimmed || localInput.endsWith(' ')) {
      setGhostText('');
      return;
    }

    // 方案 C: 字数锁（防干扰模式）。超过 50 个字不再提供补全
    if (trimmed.length > 50) {
      setGhostText('');
      return;
    }

    // 方案 A: 标点触发。如果字数超过 12 个字，只在遇到停顿标点时触发
    if (trimmed.length > 12) {
      const endsWithPunctuation = /[。？！.?!,，、；;:：]$/.test(trimmed);
      if (!endsWithPunctuation) {
        setGhostText('');
        return;
      }
    }

    const handler = setTimeout(async () => {
      // 方案 B: 强制冷却限制频率（5秒内最多触发1次）
      const now = Date.now();
      if (now - autocompleteLastReqRef.current < 5000) {
        return;
      }

      setIsPredicting(true);
      try {
        autocompleteLastReqRef.current = Date.now();
        const res = await client.post<any>('/api/chat/autocomplete', { prefix: localInput }, { signal: controller.signal });
        if (cancelled) return;
        if (res && res.completion) {
          setGhostText(res.completion);
        } else {
          setGhostText('');
        }
      } catch (e) {
        if (!cancelled) setGhostText('');
      } finally {
        if (!cancelled) setIsPredicting(false);
      }
    }, 800);

    return () => {
      cancelled = true;
      clearTimeout(handler);
      controller.abort();
    };
  }, [localInput, client]);

  const uploadFile = useCallback(async (file: File): Promise<{ id: string; name: string; contentType: string; url: string }> => {
    const formData = new FormData();
    formData.append('file', file);
    if (sessionIdRef.current) formData.append('sessionId', sessionIdRef.current);

    const data = await client.post<any>('/api/upload', formData);
    return {
      id: data.id,
      name: data.originalName || file.name,
      contentType: data.mimetype || file.type || 'application/octet-stream',
      url: data.url
    };
  }, [client, sessionIdRef]);

  const addFiles = useCallback((files: File[]) => {
    const newAtts = files.map(f => ({
      id: Math.random().toString(36).substring(7),
      file: f,
      name: f.name,
      contentType: f.type || 'application/octet-stream',
      isUploading: true,
      sizeBytes: f.size,
    }));

    setAttachments(prev => [...prev, ...newAtts]);

    newAtts.forEach(async (att) => {
      try {
        if (localAttachments) {
          // Entry 7: read bytes locally; no Gateway upload. Image
          // preview uses a data URL capped to inline-sized files.
          const buffer = await att.file.arrayBuffer();
          const bytes = new Uint8Array(buffer);
          let binary = '';
          for (let offset = 0; offset < bytes.length; offset += 0x8000) {
            binary += String.fromCharCode(
              ...bytes.subarray(offset, offset + 0x8000));
          }
          const dataBase64 = btoa(binary);
          setAttachments(prev => prev.map(p =>
            p.id === att.id ? {
              ...p, isUploading: false, localDataBase64: dataBase64,
              url: p.contentType.startsWith('image/')
                && att.file.size <= 10 * 1024 * 1024
                ? `data:${p.contentType};base64,${dataBase64}` : undefined,
            } : p
          ));
          return;
        }
        const result = await uploadFile(att.file);
        setAttachments(prev => prev.map(p =>
          p.id === att.id ? { ...p, isUploading: false, attachmentId: result.id, contentType: result.contentType, url: result.url } : p
        ));
      } catch (err) {
        console.error('Upload failed for', att.name, err);
        setAttachments(prev => prev.filter(p => p.id !== att.id));
      }
    });
  }, [localAttachments, uploadFile]);

  /** Entry 7: @ workspace-file reference (host reads at send time). */
  const addReference = useCallback((
    referencePath: string, name: string, contentType: string,
  ) => {
    setAttachments(prev => prev.some(a => a.referencePath === referencePath)
      ? prev
      : [...prev, {
          id: `ref-${referencePath}`,
          name, contentType, referencePath, isUploading: false,
        }]);
  }, []);

  const removeReference = useCallback((referencePath: string) => {
    setAttachments(prev =>
      prev.filter(a => a.referencePath !== referencePath));
  }, []);

  const clearAttachments = useCallback(() => setAttachments([]), []);
  /** Put back attachments a failed send had consumed (docs/architecture/session-reliability.md). */
  const restoreAttachments = useCallback(
    (restored: PendingAttachment[]) => {
      setAttachments((previous) => [
        ...restored.filter(
          (item) => !previous.some((entry) => entry.id === item.id)),
        ...previous,
      ]);
    }, []);

  const removeFile = useCallback((id: string) => {
    setAttachments(prev => prev.filter(a => a.id !== id));
  }, []);

  const onFormSubmit = useCallback(async (e?: any) => {
    if (e && typeof e.preventDefault === 'function') e.preventDefault();
    if (attachments.some(a => a.isUploading)) return;
    if ((!localInput.trim() && attachments.length === 0) || isLoading) return;

    let activeSessionId = sessionIdRef.current;
    if (!activeSessionId && !incognito) {
      setIsLocalThinking(true);
      const newId = await createSession(workspacePath);
      if (!newId) {
        setIsLocalThinking(false);
        console.error('[ChatSession] Failed to create session');
        return;
      }
      activeSessionId = newId;
      sessionIdRef.current = newId;
      onSessionCreated?.(newId);
      navigate(`/chat/${newId}`, { state: { autoSubmit: true } });
      return;
    }

    setIsLocalThinking(true);
    userScrolledUpRef.current = false;
    const val = localInput;
    const currentSkill = selectedSkill;
    setLocalInput('');
    setSelectedSkill(null);
    const filesToUpload = [...attachments];
    setAttachments([]);

    try {
      const preparedAttachments = filesToUpload.length > 0 ? filesToUpload.map(a => ({
        id: a.attachmentId!,
        name: a.name,
        contentType: a.contentType,
        url: a.url!
      })) : undefined;
      
      const parts: any[] = [];
      if (currentSkill) {
        parts.push({ type: 'skill', name: currentSkill.name, provider: currentSkill.provider });
      }
      if (val.trim()) {
        parts.push({ type: 'text', text: val.trim() });
      }
      const pendingUiContext = consumePendingUiContext?.();
      if (pendingUiContext) {
        parts.push({ type: 'text', text: pendingUiContext });
      }
      
      const userMessage = { 
        role: 'user', 
        content: val, // fallback for older rendering, but parts is truth
        parts: parts.length > 0 ? parts : undefined,
        experimental_attachments: preparedAttachments 
      };
      const headers = token && token !== 'cookie'
        ? { Authorization: `Bearer ${token}` }
        : undefined;
      await sendMessage(userMessage as any, {
        headers,
        body: {
          // Auto sends no modelId so the Gateway routes by peak/off-peak.
          modelId: wireModelId(selectedModelId),
          reasoningEffort,
          search: isSearchMode,
          knowledge: isKnowledgeMode,
          sessionId: incognito ? null : activeSessionId,
          ...(incognito && { incognito: true }),
        }
      });
    } catch (err) {
      console.error(err);
      setIsLocalThinking(false);
      setLocalInput(val);
      setAttachments(filesToUpload);
      // Issue 12: a failed send keeps the skill chip selection so
      // resending does not require picking the skill again. A newer
      // pick made while sending wins over the restored one.
      if (currentSkill) {
        setSelectedSkill((previous) => previous ?? currentSkill);
      }
    }
  }, [
    localInput, 
    selectedSkill,
    attachments, 
    isLoading, 
    sessionIdRef, 
    setIsLocalThinking, 
    createSession,
    onSessionCreated,
    workspacePath,
    navigate, 
    userScrolledUpRef, 
    sendMessage, 
    token,
    selectedModelId,
    reasoningEffort,
    isSearchMode, 
    isKnowledgeMode,
    incognito
  ]);

  // Handle auto-resize
  useEffect(() => {
    if (textAreaRef.current) {
      textAreaRef.current.style.height = 'auto';
      textAreaRef.current.style.height = `${Math.min(textAreaRef.current.scrollHeight, 200)}px`;
    }
  }, [localInput]);

  return {
    localInput,
    setLocalInput,
    selectedSkill,
    setSelectedSkill,
    attachments,
    addFiles,
    addReference,
    removeReference,
    clearAttachments,
    restoreAttachments,
    removeFile,
    textAreaRef,
    onFormSubmit,
    uploadFile,
    ghostText,
    setGhostText,
    isPredicting
  };
}
