'use client';

import type { ReasoningEffort } from '@ocean/contracts';
import type { WorkspaceSnapshot } from '@ocean/contracts';
import { useState, useCallback, useRef, useEffect } from 'react';
import { api } from './api-client';
import { usePersistedDraft } from './usePersistedDraft';
import { wireModelId } from './model-selection';
import {
  isCloudFileMentionId, judgeAttachmentBatch,
  MAX_MESSAGE_ATTACHMENT_BYTES, referenceFitsCap,
  type AttachmentRejectReason,
} from './composer';

export type PendingAttachmentStatus = 'uploading' | 'ready' | 'failed';

export interface PendingAttachment {
  id: string;
  /** Server attachment record id (owner-bound at upload); the local
   *  `id` above only keys the pending list. */
  attachmentId?: string;
  file?: File;
  name: string;
  contentType: string;
  url?: string;
  /** Object URL for the card thumbnail, created the moment an image
   *  is attached so the card shows the picture before (and while)
   *  bytes upload; revoked when the card leaves the draft. */
  previewUrl?: string;
  isUploading: boolean;
  status: PendingAttachmentStatus;
  /** Why the card failed: a cap reason, or 'upload' / 'reference'
   *  for a transfer or bound-repository read failure. The card
   *  stays visible with retry/remove until the user acts. */
  errorReason?: AttachmentRejectReason | 'upload' | 'reference';
  errorMessage?: string;
  /** Entry 7 local mode: bytes stay on this machine and ride the
   *  local model request; never uploaded to the Gateway. */
  localDataBase64?: string;
  /** @ workspace-file reference: local "<rootIndex>:<relative path>"
   *  the host reads confined to the session roots at send time, or
   *  cloud "repo:<repository-relative path>" read from the bound
   *  repository at send time. */
  referencePath?: string;
  sizeBytes?: number;
}

/** One composer draft, snapshotted for immediate or queued sending. */
export interface ComposerSnapshot {
  text: string;
  attachments: PendingAttachment[];
  skill: { name: string; provider: string; desc?: string; icon?: any } | null;
  search: boolean;
  knowledge: boolean;
  /** Generative-UI context captured with the draft, so a queued
   *  send carries the context that was current when it was queued. */
  uiContext?: string | null;
}

/** Cloud @ reference resolution: read one bound-repository file.
 *  Throws with a user-facing message when the file cannot ride the
 *  message (missing, binary, truncated, over the cap). */
export type CloudReferenceResolver = (
  repositoryPath: string,
) => Promise<{ name: string; contentType: string; file: File }>;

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
  /** Cloud bound-repository @ file reader; absent when no
   *  repository is bound (no cloud file mentions are offered). */
  resolveCloudReference?: CloudReferenceResolver;
  /** Visible notice for a refused submit (uploading/failed cards). */
  onNotice?: (reason: 'uploading' | 'failed-attachments') => void;
  /** Cards restored after a failed send: their @ mention nodes
   *  are not in the restored text, so the host stops treating
   *  the editor as their owner. */
  onRestoreAttachments?: (restored: PendingAttachment[]) => void;
  /** Draft persistence scope (session id / draft / side chat);
   * null (incognito) never persists (notification-reliability §3). */
  draftScope?: string | null;
}

function imagePreviewUrl(file: File): string | undefined {
  if (!file.type.startsWith('image/')
      || typeof URL === 'undefined'
      || typeof URL.createObjectURL !== 'function') {
    return undefined;
  }
  try {
    return URL.createObjectURL(file);
  } catch {
    return undefined;
  }
}

function revokePreview(attachment: PendingAttachment) {
  if (attachment.previewUrl?.startsWith('blob:')
      && typeof URL !== 'undefined'
      && typeof URL.revokeObjectURL === 'function') {
    URL.revokeObjectURL(attachment.previewUrl);
  }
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
  localAttachments, resolveCloudReference, onNotice, onRestoreAttachments,
  draftScope = null
}: UseChatInputProps) {
  const [localInput, setLocalInput] = useState('');
  const [selectedSkill, setSelectedSkill] = useState<{ name: string; provider: string; desc?: string; icon?: any } | null>(null);
  const [attachments, setAttachments] = useState<PendingAttachment[]>([]);
  const attachmentsRef = useRef<PendingAttachment[]>([]);
  attachmentsRef.current = attachments;
  const [ghostText, setGhostText] = useState<string>('');
  const [isPredicting, setIsPredicting] = useState<boolean>(false);
  const textAreaRef = useRef<HTMLTextAreaElement>(null);
  const autocompleteLastReqRef = useRef<number>(0);

  // 输入草稿按会话持久化（notification-reliability §3）：
  // 每会话一份、刷新/重启恢复、无痕不落盘。
  usePersistedDraft({
    scope: draftScope,
    text: localInput,
    setText: setLocalInput,
    skill: selectedSkill,
    setSkill: (skill) => setSelectedSkill(
      skill ? { name: skill.name, provider: skill.provider } : null),
  });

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

  const patchAttachment = useCallback((
    id: string, patch: Partial<PendingAttachment>,
  ) => {
    setAttachments(prev => prev.map(p =>
      p.id === id ? { ...p, ...patch } : p));
  }, []);

  /** Move one card's bytes to their destination (Gateway upload in
   *  the cloud, in-memory base64 locally). Failure keeps the card,
   *  marked failed with its reason — never a silent removal. */
  const transferAttachment = useCallback(async (
    att: PendingAttachment,
  ) => {
    if (!att.file) return;
    patchAttachment(att.id, {
      status: 'uploading', isUploading: true,
      errorReason: undefined, errorMessage: undefined,
    });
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
        patchAttachment(att.id, {
          status: 'ready', isUploading: false,
          localDataBase64: dataBase64,
          url: att.contentType.startsWith('image/')
            && att.file.size <= 10 * 1024 * 1024
            ? `data:${att.contentType};base64,${dataBase64}` : undefined,
        });
        return;
      }
      const result = await uploadFile(att.file);
      patchAttachment(att.id, {
        status: 'ready', isUploading: false,
        attachmentId: result.id, contentType: result.contentType,
        url: result.url,
      });
    } catch (err) {
      patchAttachment(att.id, {
        status: 'failed', isUploading: false, errorReason: 'upload',
        errorMessage: err instanceof Error ? err.message : String(err),
      });
    }
  }, [localAttachments, patchAttachment, uploadFile]);

  const addFiles = useCallback((files: File[]) => {
    if (files.length === 0) return;
    // One cap set in both environments (cloud included): over-limit
    // files become failed cards with the reason on the card, the
    // rest attach normally. Nothing uploads before this check.
    const verdict = judgeAttachmentBatch(
      attachmentsRef.current.filter(att => att.status !== 'failed'),
      files.map(file => ({
        file, name: file.name, sizeBytes: file.size,
      })),
    );
    const accepted: PendingAttachment[] = verdict.accepted.map(
      ({ file }) => ({
        id: Math.random().toString(36).substring(7)
          + Date.now().toString(36),
        file,
        name: file.name,
        contentType: file.type || 'application/octet-stream',
        isUploading: true,
        status: 'uploading' as const,
        sizeBytes: file.size,
        previewUrl: imagePreviewUrl(file),
      }));
    const rejected: PendingAttachment[] = verdict.rejected.map(
      ({ file: candidate, reason }) => {
        const file = candidate.file;
        return {
        id: Math.random().toString(36).substring(7)
          + Date.now().toString(36),
        file,
        name: file.name,
        contentType: file.type || 'application/octet-stream',
        isUploading: false,
        status: 'failed' as const,
        errorReason: reason,
        sizeBytes: file.size,
        previewUrl: imagePreviewUrl(file),
        };
      });
    setAttachments(prev => [...prev, ...accepted, ...rejected]);
    accepted.forEach(att => { void transferAttachment(att); });
  }, [transferAttachment]);

  /** Retry one failed card. Cap failures re-judge against the rest
   *  of the draft (removing another card may make room); transfer
   *  failures re-run the upload/read. */
  const retryFile = useCallback((id: string) => {
    const att = attachmentsRef.current.find(entry => entry.id === id);
    if (!att || att.status !== 'failed') return;
    if (att.referencePath) {
      // A reference that failed the count cap only recovers when
      // another card made room; a read failure retries the read
      // at the next send.
      const others = attachmentsRef.current.filter(
        entry => entry.id !== id);
      if (!referenceFitsCap(others)) {
        patchAttachment(id, { errorReason: 'too-many' });
        return;
      }
      patchAttachment(id, {
        status: 'ready', errorReason: undefined, errorMessage: undefined,
      });
      return;
    }
    if (!att.file) return;
    if (att.errorReason === 'upload') {
      void transferAttachment(att);
      return;
    }
    const others = attachmentsRef.current.filter(
      entry => entry.id !== id && entry.status !== 'failed');
    const verdict = judgeAttachmentBatch(others, [{
      file: att.file, name: att.name, sizeBytes: att.file.size,
    }]);
    if (verdict.rejected.length > 0) {
      patchAttachment(id, { errorReason: verdict.rejected[0].reason });
      return;
    }
    void transferAttachment(att);
  }, [patchAttachment, transferAttachment]);

  /** @ workspace-file reference (read at send time, both
   *  environments; see PendingAttachment.referencePath). */
  const addReference = useCallback((
    referencePath: string, name: string, contentType: string,
  ) => {
    setAttachments(prev => {
      if (prev.some(a => a.referencePath === referencePath)) return prev;
      // References count toward the per-message cap like picked
      // files: over the cap the card is failed with the reason,
      // never silently admitted or silently dropped.
      const fits = referenceFitsCap(prev);
      return [...prev, {
        id: `ref-${referencePath}`,
        name, contentType, referencePath, isUploading: false,
        status: fits ? 'ready' as const : 'failed' as const,
        ...(fits ? {} : { errorReason: 'too-many' as const }),
      }];
    });
  }, []);

  const removeReference = useCallback((referencePath: string) => {
    setAttachments(prev =>
      prev.filter(a => a.referencePath !== referencePath));
  }, []);

  const clearAttachments = useCallback(() => {
    attachmentsRef.current.forEach(revokePreview);
    setAttachments([]);
  }, []);
  /** Put back attachments a failed send had consumed (docs/specs/session-reliability.md). */
  const restoreAttachments = useCallback(
    (restored: PendingAttachment[]) => {
      onRestoreAttachments?.(restored);
      setAttachments((previous) => [
        ...restored.filter(
          (item) => !previous.some((entry) => entry.id === item.id)),
        ...previous,
      ]);
    }, [onRestoreAttachments]);

  const removeFile = useCallback((id: string) => {
    const att = attachmentsRef.current.find(entry => entry.id === id);
    if (att) revokePreview(att);
    setAttachments(prev => prev.filter(a => a.id !== id));
  }, []);

  /** Snapshot the current draft and clear the composer, for a
   *  queued send. Returns null when there is nothing to send or a
   *  card still blocks sending (the notice says which). */
  const takeSnapshot = useCallback((): ComposerSnapshot | null => {
    const current = attachmentsRef.current;
    if (current.some(a => a.status === 'uploading')) {
      onNotice?.('uploading');
      return null;
    }
    if (current.some(a => a.status === 'failed')) {
      onNotice?.('failed-attachments');
      return null;
    }
    if (!localInput.trim() && current.length === 0) return null;
    const snapshot: ComposerSnapshot = {
      text: localInput,
      attachments: current,
      skill: selectedSkill,
      search: isSearchMode,
      knowledge: isKnowledgeMode,
      uiContext: consumePendingUiContext?.() ?? null,
    };
    setLocalInput('');
    setSelectedSkill(null);
    setAttachments([]);
    return snapshot;
  }, [consumePendingUiContext, isKnowledgeMode, isSearchMode, localInput, onNotice, selectedSkill]);

  /**
   * Cloud send. With no snapshot it sends the current draft (and
   * restores it on failure); with a snapshot it sends that queued
   * draft and reports success/failure to the queue, which keeps a
   * failed entry visible instead of restoring over a newer draft.
   */
  const onFormSubmit = useCallback(async (
    e?: any, snapshot?: ComposerSnapshot,
  ): Promise<boolean> => {
    if (e && typeof e.preventDefault === 'function') e.preventDefault();
    const draft: ComposerSnapshot = snapshot ?? {
      text: localInput,
      attachments,
      skill: selectedSkill,
      search: isSearchMode,
      knowledge: isKnowledgeMode,
    };
    if (draft.attachments.some(a => a.status === 'uploading')) {
      onNotice?.('uploading');
      return false;
    }
    if (draft.attachments.some(a => a.status === 'failed'
        && !(snapshot && a.errorReason === 'reference'))) {
      onNotice?.('failed-attachments');
      return false;
    }
    if ((!draft.text.trim() && draft.attachments.length === 0)
        || (!snapshot && isLoading)) return false;

    // Cloud @ references resolve before anything is consumed: read
    // the bound-repository file and upload it through the same
    // owner-bound attachment path as a picked file, so the message
    // carries a normal attachment record. A read failure marks the
    // card failed and keeps the whole draft.
    const resolved = [...draft.attachments];
    for (let index = 0; index < resolved.length; index += 1) {
      const att = resolved[index];
      if (!att.referencePath || !isCloudFileMentionId(att.referencePath)
          || att.attachmentId) {
        continue;
      }
      try {
        if (!resolveCloudReference) {
          throw new Error('No cloud repository is bound.');
        }
        const read = await resolveCloudReference(
          att.referencePath.slice('repo:'.length));
        const othersBytes = resolved.reduce(
          (sum, entry, entryIndex) => entryIndex === index
            ? sum : sum + (entry.sizeBytes ?? 0), 0);
        if (othersBytes + read.file.size
            > MAX_MESSAGE_ATTACHMENT_BYTES) {
          throw new Error(
            'Referenced file exceeds the per-message attachment limit.');
        }
        const uploaded = await uploadFile(read.file);
        resolved[index] = {
          ...att, attachmentId: uploaded.id, name: uploaded.name,
          contentType: uploaded.contentType, url: uploaded.url,
          sizeBytes: read.file.size,
        };
      } catch (err) {
        const failed: PendingAttachment = {
          ...att, status: 'failed', errorReason: 'reference',
          errorMessage: err instanceof Error ? err.message : String(err),
        };
        if (snapshot) {
          snapshot.attachments = resolved.map(
            (entry, entryIndex) => entryIndex === index ? failed : entry);
        } else {
          patchAttachment(att.id, {
            status: 'failed', errorReason: 'reference',
            errorMessage: failed.errorMessage,
          });
        }
        onNotice?.('failed-attachments');
        return false;
      }
    }
    if (snapshot) snapshot.attachments = resolved;

    let activeSessionId = sessionIdRef.current;
    if (!activeSessionId && !incognito) {
      setIsLocalThinking(true);
      const newId = await createSession(workspacePath);
      if (!newId) {
        setIsLocalThinking(false);
        console.error('[ChatSession] Failed to create session');
        return false;
      }
      activeSessionId = newId;
      sessionIdRef.current = newId;
      onSessionCreated?.(newId);
      navigate(`/chat/${newId}`, { state: { autoSubmit: true } });
      return true;
    }

    setIsLocalThinking(true);
    userScrolledUpRef.current = false;
    const val = draft.text;
    const currentSkill = draft.skill;
    if (!snapshot) {
      setLocalInput('');
      setSelectedSkill(null);
      setAttachments([]);
    }

    try {
      const preparedAttachments = resolved.length > 0
        ? resolved.map(a => ({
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
      const pendingUiContext = snapshot
        ? snapshot.uiContext : consumePendingUiContext?.();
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
          search: draft.search,
          knowledge: draft.knowledge,
          sessionId: incognito ? null : activeSessionId,
          ...(incognito && { incognito: true }),
        }
      });
      resolved.forEach(revokePreview);
      return true;
    } catch (err) {
      console.error(err);
      setIsLocalThinking(false);
      if (!snapshot) {
        setLocalInput((previous) => previous || val);
        restoreAttachments(resolved);
        // Issue 12: a failed send keeps the skill chip selection so
        // resending does not require picking the skill again. A newer
        // pick made while sending wins over the restored one.
        if (currentSkill) {
          setSelectedSkill((previous) => previous ?? currentSkill);
        }
      }
      return false;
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
    incognito,
    onNotice,
    patchAttachment,
    resolveCloudReference,
    restoreAttachments,
    uploadFile,
    consumePendingUiContext,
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
    retryFile,
    addReference,
    removeReference,
    clearAttachments,
    restoreAttachments,
    removeFile,
    takeSnapshot,
    textAreaRef,
    onFormSubmit,
    uploadFile,
    ghostText,
    setGhostText,
    isPredicting
  };
}
