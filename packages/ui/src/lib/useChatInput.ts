'use client';

import type { ReasoningEffort } from '@ocean/contracts';
import type { WorkspaceSnapshot } from '@ocean/contracts';
import { useState, useCallback, useRef, useEffect } from 'react';
import { api } from './api-client';
import {
  clearPersistedDraftIfMatches, usePersistedDraft, writePersistedDraft,
} from './usePersistedDraft';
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
  /** First-send snapshot (§7): failure restores the draft like an
   *  immediate send, unlike a queued entry which stays queued. */
  restoreOnFailure?: boolean;
  /** Session this first-send snapshot created. */
  firstSendSessionId?: string;
  /** Draft scope the snapshot was consumed from (storage cleanup). */
  firstSendDraftScope?: string | null;
}

export type FirstSendPhase = 'creating' | 'pending-send';

/**
 * First-send guard (§7): one draft submission creates at most
 * one session and sends at most once. While creation is in
 * flight, duplicate submits (Enter, send button) are refused
 * and edits merge into the snapshot taken at creation success;
 * the created snapshot is then taken exactly once by the
 * auto-submit in the new session. Queued snapshots wait for
 * the first send to settle instead of overtaking it.
 */
export class FirstSendGate {
  phase: FirstSendPhase | null = null;
  private pending: ComposerSnapshot | null = null;
  private settleWaiters: Array<() => void> = [];

  get pendingSessionId(): string | null {
    return this.pending?.firstSendSessionId ?? null;
  }

  beginCreate(): boolean {
    if (this.phase !== null) return false;
    this.phase = 'creating';
    return true;
  }

  failCreate(): void {
    if (this.phase === 'creating') this.phase = null;
    this.flushWaiters();
  }

  markPending(snapshot: ComposerSnapshot): void {
    this.pending = snapshot;
    this.phase = 'pending-send';
  }

  takePending(sessionId: string): ComposerSnapshot | null {
    if (!this.pending
        || this.pending.firstSendSessionId !== sessionId) return null;
    const snapshot = this.pending;
    this.pending = null;
    return snapshot;
  }

  completePending(): void {
    this.pending = null;
    this.phase = null;
    this.flushWaiters();
  }

  /** User switched away before the auto-submit ran: drop the
   *  in-memory send; the persisted draft backup stays under the
   *  created session's scope and loads on return. */
  abandonPendingForOther(sessionId: string): boolean {
    if (this.phase !== 'pending-send'
        || this.pendingSessionId === sessionId) return false;
    this.completePending();
    return true;
  }

  waitSettled(): Promise<void> {
    if (this.phase === null) return Promise.resolve();
    return new Promise((resolve) => {
      this.settleWaiters.push(resolve);
    });
  }

  private flushWaiters(): void {
    const waiters = this.settleWaiters;
    this.settleWaiters = [];
    waiters.forEach((resolve) => resolve());
  }
}

export type FirstSendBlocker =
  | 'empty' | 'uploading' | 'failed-attachments';

/**
 * Merge the attachments resolved at submit time with the
 * composer's latest cards (§7): edits while session creation is
 * in flight win — a card deleted meanwhile is not sent, a card
 * added meanwhile joins the snapshot, and a surviving card keeps
 * its latest state plus the upload identity resolution gave it.
 */
export function mergeFirstSendAttachments(
  resolved: PendingAttachment[],
  current: PendingAttachment[],
): PendingAttachment[] {
  const resolvedById = new Map(resolved.map((att) => [att.id, att]));
  return current.map((att) => {
    const before = resolvedById.get(att.id);
    if (!before) return att;
    return {
      ...before,
      ...att,
      attachmentId: att.attachmentId ?? before.attachmentId,
      url: att.url ?? before.url,
      sizeBytes: att.sizeBytes ?? before.sizeBytes,
    };
  });
}

/**
 * Why a first-send snapshot cannot send yet, or null when it can.
 * A card still uploading (or ready with no uploaded/read bytes
 * behind it) and a failed card block; a reference card that
 * failed its read may retry through the send itself when
 * `allowReferenceRetry` (the auto-submit of a snapshot), matching
 * the send paths' existing exception. An emptied draft (text
 * cleared and every card deleted in flight) is its own outcome:
 * nothing sends and nothing is resurrected.
 */
export function firstSendBlocker(
  draft: { text: string; attachments: PendingAttachment[] },
  allowReferenceRetry = false,
): FirstSendBlocker | null {
  if (draft.attachments.some((att) => att.status === 'uploading'
      || (att.status === 'ready' && !att.attachmentId
        && !att.referencePath && !att.localDataBase64))) {
    return 'uploading';
  }
  if (draft.attachments.some((att) => att.status === 'failed'
      && !(allowReferenceRetry && att.errorReason === 'reference'))) {
    return 'failed-attachments';
  }
  if (!draft.text.trim() && draft.attachments.length === 0) {
    return 'empty';
  }
  return null;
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
  const localInputRef = useRef('');
  localInputRef.current = localInput;
  const selectedSkillRef = useRef(selectedSkill);
  selectedSkillRef.current = selectedSkill;
  const draftScopeRef = useRef(draftScope);
  draftScopeRef.current = draftScope;
  const searchRef = useRef(isSearchMode);
  searchRef.current = isSearchMode;
  const knowledgeRef = useRef(isKnowledgeMode);
  knowledgeRef.current = isKnowledgeMode;
  // First-send guard (§7), reactive phase for queue busy state.
  const firstSendGateRef = useRef<FirstSendGate | null>(null);
  firstSendGateRef.current ??= new FirstSendGate();
  const [firstSendPhase, setFirstSendPhase] =
    useState<FirstSendPhase | null>(null);
  const syncFirstSendPhase = useCallback(() => {
    setFirstSendPhase(firstSendGateRef.current!.phase);
  }, []);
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
    // The migrated draft under the new session is the backup of
    // the first-send snapshot, not a draft to resurrect into
    // the composer (§7); it loads again only if the pending
    // send is abandoned.
    suppressLoad: (scope) =>
      firstSendGateRef.current!.pendingSessionId === scope,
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

  /** §7 failure restore: text, attachments and skill chip come
   *  back; anything typed or picked meanwhile wins. */
  const restoreDraft = useCallback((draft: ComposerSnapshot) => {
    setLocalInput((previous) => previous || draft.text);
    if (draft.attachments.length) restoreAttachments(draft.attachments);
    if (draft.skill) {
      setSelectedSkill((previous) => previous ?? draft.skill);
    }
  }, [restoreAttachments]);

  /** Drop the persisted first-send backup after success (§7) —
   *  only the backup itself: a draft typed while the first send
   *  was in flight keeps its persisted copy. When the composer
   *  still shows that scope, its current draft is written over
   *  the slot so no sent text can resurrect on refresh; a scope
   *  the composer has left is cleared only while its stored
   *  draft still matches the sent snapshot. */
  const clearFirstSendDraft = useCallback(
    (snapshot: ComposerSnapshot) => {
      const composerDraft = {
        text: localInputRef.current,
        skill: selectedSkillRef.current,
      };
      const composerHasDraft = composerDraft.text !== ''
        || composerDraft.skill !== null;
      const scopes = [...new Set([
        snapshot.firstSendDraftScope,
        snapshot.firstSendSessionId,
      ])];
      for (const scope of scopes) {
        if (scope && draftScopeRef.current === scope
            && composerHasDraft) {
          writePersistedDraft(scope, composerDraft);
        } else {
          clearPersistedDraftIfMatches(scope, snapshot);
        }
      }
    }, []);

  const takePendingFirstSend = useCallback((sessionId: string) => {
    const snapshot = firstSendGateRef.current!.takePending(sessionId);
    syncFirstSendPhase();
    return snapshot;
  }, [syncFirstSendPhase]);

  const completePendingFirstSend = useCallback(() => {
    firstSendGateRef.current!.completePending();
    syncFirstSendPhase();
  }, [syncFirstSendPhase]);

  const abandonPendingFirstSend = useCallback((sessionId: string) => {
    if (firstSendGateRef.current!.abandonPendingForOther(sessionId)) {
      syncFirstSendPhase();
    }
  }, [syncFirstSendPhase]);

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
    // First-send guard (§7): duplicate submits while creation is
    // in flight neither create nor send again (edits merge into
    // the snapshot); a queued snapshot waits for the first send
    // to settle instead of overtaking it. The first-send
    // snapshot itself is exempt — it is the send being waited on.
    const gate = firstSendGateRef.current!;
    if (gate.phase !== null && !snapshot?.restoreOnFailure) {
      if (!snapshot) return gate.phase === 'creating';
      await gate.waitSettled();
    }
    const draft: ComposerSnapshot = snapshot ?? {
      text: localInput,
      attachments,
      skill: selectedSkill,
      search: isSearchMode,
      knowledge: isKnowledgeMode,
    };
    const blocker = firstSendBlocker(draft, Boolean(snapshot));
    if (blocker === 'uploading' || blocker === 'failed-attachments') {
      onNotice?.(blocker);
      // A first-send snapshot refused here goes back to the
      // composer (§7); releasing the gate must not eat it.
      if (snapshot?.restoreOnFailure) {
        restoreDraft(snapshot);
        setIsLocalThinking(false);
      }
      return false;
    }
    if (blocker === 'empty' || (!snapshot && isLoading)) {
      if (snapshot?.restoreOnFailure) {
        restoreDraft(snapshot);
        setIsLocalThinking(false);
      }
      return false;
    }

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
          if (snapshot.restoreOnFailure) {
            restoreDraft({ ...snapshot, attachments: snapshot.attachments });
          }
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
      if (!gate.beginCreate()) {
        // Lost the race with a concurrent first submit (§7).
        if (!snapshot) return true;
        await gate.waitSettled();
        activeSessionId = sessionIdRef.current;
        if (!activeSessionId) return false;
      } else {
        syncFirstSendPhase();
        setIsLocalThinking(true);
        let autoSubmit = true;
        let newId: string | null = null;
        try {
          newId = await createSession(workspacePath);
        } catch {
          newId = null;
        }
        if (!newId) {
          // Creation failed: the draft was never consumed.
          gate.failCreate();
          syncFirstSendPhase();
          setIsLocalThinking(false);
          console.error('[ChatSession] Failed to create session');
          return false;
        }
        if (!snapshot) {
          // Snapshot the latest state (§7): edits during creation
          // merge in with the latest edit winning — deletions
          // take effect, additions join.
          const pending: ComposerSnapshot = {
            text: localInputRef.current,
            attachments: mergeFirstSendAttachments(
              resolved, attachmentsRef.current),
            skill: selectedSkillRef.current,
            search: searchRef.current,
            knowledge: knowledgeRef.current,
            uiContext: consumePendingUiContext?.() ?? null,
            restoreOnFailure: true,
            firstSendSessionId: newId,
            firstSendDraftScope: draftScope,
          };
          const blocker = firstSendBlocker(pending);
          if (blocker) {
            // Not consumed: an emptied draft sends nothing and is
            // not resurrected; a card added in flight that is
            // still uploading or failed keeps the whole draft in
            // the composer of the created session, notice shown,
            // to send once ready / retried / removed — the first
            // send never silently falls through. Persist the
            // latest text/skill under the new session so the
            // scope-change load cannot wipe it with a stale
            // backup; attachment cards stay in composer state.
            gate.completePending();
            // No auto-submit: the kept draft must not be
            // resubmitted (or read as a system command) by the
            // navigation effect.
            autoSubmit = false;
            writePersistedDraft(newId, pending);
            setIsLocalThinking(false);
            if (blocker !== 'empty') onNotice?.(blocker);
          } else {
            // Consume the draft now: clear the composer and let
            // the auto-submit in the new session send the
            // snapshot — draft migration must not carry sent
            // text back into the input.
            gate.markPending(pending);
            setLocalInput('');
            setSelectedSkill(null);
            setAttachments([]);
          }
        } else {
          // A queued snapshot started creation: it becomes the
          // pending first send, failure restoring it (§7)
          // instead of dropping it with the queue entry.
          gate.markPending({
            ...snapshot,
            attachments: resolved,
            restoreOnFailure: true,
            firstSendSessionId: newId,
            firstSendDraftScope: draftScope,
          });
        }
        syncFirstSendPhase();
        sessionIdRef.current = newId;
        onSessionCreated?.(newId);
        navigate(`/chat/${newId}`,
          autoSubmit ? { state: { autoSubmit: true } } : undefined);
        return true;
      }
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
      if (snapshot?.restoreOnFailure) clearFirstSendDraft(snapshot);
      return true;
    } catch (err) {
      console.error(err);
      setIsLocalThinking(false);
      if (!snapshot || snapshot.restoreOnFailure) {
        restoreDraft({
          ...draft, text: val, attachments: resolved,
          skill: currentSkill,
        });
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
    draftScope,
    syncFirstSendPhase,
    restoreDraft,
    clearFirstSendDraft,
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
    firstSendPhase,
    takePendingFirstSend,
    completePendingFirstSend,
    abandonPendingFirstSend,
    clearFirstSendDraft,
    textAreaRef,
    onFormSubmit,
    uploadFile,
    ghostText,
    setGhostText,
    isPredicting
  };
}
