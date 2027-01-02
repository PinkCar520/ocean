import React, { useEffect, useRef, useState } from 'react';
import { MessagesSquare, Pencil, RotateCcw } from 'lucide-react';
import type { ReasoningEffort } from '@ocean/contracts';
import { ChatInput } from './ChatInput';
import { ChatMarkdown } from './ChatMarkdown';
import { ApprovalCard } from '../ApprovalCard';
import { InquiryWizardCard } from '../InquiryWizardCard';
import { PlanReviewCard } from './PlanReviewCard';
import {
  parseSideChatChunk, sideChatTitle,
  type SideChat, type SideChatApproval, type SideChatInquiry,
  type SideChatMessage,
} from '../../lib/activity-data';
import {
  answerInquiry, decideApproval,
  selectPlanReviewMode,
} from '../../lib/run-interaction';
import { wireModelId } from '../../lib/model-selection';
import {
  localInquirySteps, localTurnsToMessages,
  type LocalClassifierNotice,
  type LocalPermissionNotice,
  type LocalInquiryResponse, type LocalSessionBridge,
} from '../../lib/local-session';
import { groupToolParts } from '../../lib/tool-activity';
import { ReasoningBlock, isActiveReasoningPart } from './ReasoningBlock';
import { ToolActivity } from './ToolActivity';
import type { ChatTransport } from '../../lib/chat-host';
import {
  judgeAttachmentBatch, MAX_MESSAGE_ATTACHMENT_BYTES,
  mentionReferenceSync, parseSystemCommandText, queuedMessageLabel,
  referenceFitsCap, type MentionFileOption,
} from '../../lib/composer';
import { useSendQueue } from '../../lib/useSendQueue';
import { usePersistedDraft } from '../../lib/usePersistedDraft';
import { useConnectivity } from '../../lib/connectivity';
import { classifyNetworkError } from '../../lib/notification-reliability';
import type {
  CloudReferenceResolver, PendingAttachment,
} from '../../lib/useChatInput';

type Translate = (key: string, options?: any) => string;

export interface SideChatPaneProps {
  /** The one side chat this pane instance shows (docs/specs/workspace-panels.md):
   *  no switcher row, no new-chat button — tabs are the instances. */
  chat: SideChat;
  onChatChange: (patch: (chat: SideChat) => SideChat) => void;
  /** Main session this side chat belongs to; null before the main
   *  session exists (unsent draft / incognito): side chat is then
   *  unavailable and says so instead of creating an orphan. */
  parentSessionId: string | null;
  /** Create the persisted cloud session on first send; resolves the
   *  session id. Local chats persist under their own id. */
  onCreateSession: (title: string) => Promise<string>;
  /** /clear: drop messages, keep the session and its ownership. */
  onClearChat: () => Promise<void>;
  onRetryLoad?: () => void;
  /** Persist extra folders immediately on a persisted local chat. */
  onDirectoriesChange?: (directories: string[]) => Promise<void>;
  isLocal: boolean;
  bridge?: LocalSessionBridge;
  workspacePath?: string;
  permissionMode: 'manual' | 'auto' | 'bypass';
  /** Same handler the main composer uses: the side chat follows the
   *  main session's permission tier, so its composer shows and
   *  changes that one tier — no second permission state. */
  onPermissionModeChange?: (mode: string) => void;
  selectedModelId: string;
  /** Model catalog and picker state are the main session's: the side
   *  chat runs on the main session's current model. */
  models: any[];
  onModelChange: (id: string) => void;
  reasoningEffort?: ReasoningEffort;
  onReasoningEffortChange?: (effort: ReasoningEffort | undefined) => void;
  token: string | null;
  transport: ChatTransport;
  search: boolean;
  knowledge: boolean;
  /** Host-discovered skills for local sessions; cloud lists installed. */
  localSkills?: Array<{ name: string; description: string }>;
  /** Skill catalog load failure, shown in the skills submenu exactly
   *  as in the main composer instead of a silent empty list. */
  skillsError?: string;
  /** Local host sandbox status; warnings render above the composer
   *  exactly as in the main composer. */
  localSandbox?: {
    enabled: boolean;
    platform: 'macos' | 'windows' | 'wsl' | 'linux' | 'unknown';
    available: boolean;
    reason?: string;
    warnings?: string[];
  };
  /** @ workspace files, same source rule as the main composer:
   *  local bound folders or the main session's bound cloud
   *  repository. */
  fileMentions?: MentionFileOption[];
  fileMentionsTruncated?: boolean;
  /** Attachment card preview, hosted by the main session's
   *  Files tab exactly as the main composer's cards. */
  onPreviewAttachment?: (attachment: any) => void;
  /** Cloud bound-repository @ file reader (main session binding). */
  resolveCloudReference?: CloudReferenceResolver;
  /** Skills-menu manage/add entries jump to the library, as in the
   *  main composer. */
  onMainTabChange?: (id: string) => void;
  onOpenProject?: (id: string) => void;
  readOnly?: boolean;
  t: Translate;
}

interface LocalApproval {
  requestId: string;
  approvalId: string;
  toolName: string;
  input: unknown;
  expiresAt?: number;
  planReview?: { text: string; digest: string };
  workspacePath?: string;
  rulePattern?: string;
  classifierNotice?: LocalClassifierNotice;
  permissionNotice?: LocalPermissionNotice;
}

async function fileToBase64(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}

/**
 * Side chat pane (docs/specs/workspace-panels.md): one independent persisted session
 * owned by the main session, local and cloud under the same rules.
 * The first question creates the session (empty drafts never become
 * rows); turns run in the side chat's own history with the main
 * session's current permission mode and no memory. Tool approvals
 * and questions render as the system approval/inquiry cards on both
 * surfaces — stream chunks are never dropped.
 *
 * The composer is the main chat's ChatInput itself (docs/specs/workspace-panels.md):
 * same box, "+" menu, slash/@ completion, voice, send/stop and
 * context bar. Only the send target differs — turns go to this side
 * chat's session, never the main one. Environment/folder/branch
 * pickers stay hidden exactly as in the main composer after the
 * first message (the side chat is bound to the main session's
 * environment and workspace); permission and model remain, wired to
 * the main session's state the side chat follows.
 */
export function SideChatPane({
  chat, onChatChange, parentSessionId, onCreateSession, onClearChat,
  onRetryLoad, onDirectoriesChange, isLocal, bridge, workspacePath,
  permissionMode, onPermissionModeChange,
  selectedModelId, models, onModelChange,
  reasoningEffort, onReasoningEffortChange, token, transport, search,
  knowledge, localSkills, skillsError, localSandbox, fileMentions,
  fileMentionsTruncated, onPreviewAttachment, resolveCloudReference,
  onMainTabChange, onOpenProject, readOnly = false, t,
}: SideChatPaneProps) {
  const [input, setInput] = useState('');
  const [attachments, setAttachments] = useState<PendingAttachment[]>([]);
  const attachmentsRef = useRef<PendingAttachment[]>([]);
  attachmentsRef.current = attachments;
  const [editingIndex, setEditingIndex] = useState<number | null>(null);
  const [editText, setEditText] = useState('');
  const [editError, setEditError] = useState<string | null>(null);
  const [selectedSkill, setSelectedSkill] =
    useState<{ name: string; provider: string; desc?: string } | null>(null);
  // Side-chat draft persists per side chat (notification-reliability
  // §3), same rules as the main composer.
  usePersistedDraft({
    scope: `side:${chat.id}`,
    text: input,
    setText: setInput,
    skill: selectedSkill,
    setSkill: (skill) => setSelectedSkill(skill),
  });
  const [isModelDropdownOpen, setIsModelDropdownOpen] = useState(false);
  const [isSearchMode, setIsSearchMode] = useState(search);
  const [isKnowledgeMode, setIsKnowledgeMode] = useState(knowledge);
  const textAreaRef = useRef<HTMLTextAreaElement>(null);
  const [running, setRunning] = useState(false);
  const [toolName, setToolName] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Checkpoint capture banner, same surface as the main chat: one
  // per turn, later outcomes update its status in place.
  const [rewindWarnings, setRewindWarnings] = useState<Array<{
    turnIndex: number; status: 'partial' | 'failed';
  }>>([]);
  const [cloudApproval, setCloudApproval] =
    useState<SideChatApproval | null>(null);
  const [cloudInquiry, setCloudInquiry] =
    useState<SideChatInquiry | null>(null);
  const [interactionState, setInteractionState] =
    useState<'idle' | 'sending' | 'error'>('idle');
  const [localApproval, setLocalApproval] =
    useState<LocalApproval | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const localRequestRef = useRef<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const unavailable = !parentSessionId;
  const loading = chat.persisted && !chat.messagesLoaded && !chat.loadError;
  const composerDisabled = readOnly || unavailable || loading
    || Boolean(chat.loadError);
  const composerDisabledPlaceholder = unavailable
    ? t('chat.side_chat.no_parent')
    : loading
      ? t('chat.side_chat.loading')
      : chat.loadError
        ? t('chat.side_chat.load_failed', { message: chat.loadError })
        : readOnly
          ? t('chat.side_chat.read_only')
          : undefined;

  // Attachment cards: the same caps, thumbnails, uploading state
  // and failed-card shape as the main composer (docs/architecture/
  // composer-message-flow.md). Bytes move when the card is added
  // (Gateway upload in the cloud, in-memory base64 locally), so
  // uploading/ready/failed is visible before send, not discovered
  // after a phantom user message.
  const patchAttachment = (
    id: string, patch: Partial<PendingAttachment>,
  ) => setAttachments(prev => prev.map(entry =>
    entry.id === id ? { ...entry, ...patch } : entry));
  const transferAttachment = async (att: PendingAttachment) => {
    if (!att.file) return;
    patchAttachment(att.id, {
      status: 'uploading', isUploading: true,
      errorReason: undefined, errorMessage: undefined,
    });
    try {
      if (isLocal) {
        const dataBase64 = await fileToBase64(att.file);
        patchAttachment(att.id, {
          status: 'ready', isUploading: false, localDataBase64: dataBase64,
          url: att.contentType.startsWith('image/')
            && att.file.size <= 10 * 1024 * 1024
            ? `data:${att.contentType};base64,${dataBase64}` : undefined,
        });
        return;
      }
      const formData = new FormData();
      formData.append('file', att.file);
      if (chat.sessionId) formData.append('sessionId', chat.sessionId);
      const data = await transport.api.post<any>('/api/upload', formData);
      patchAttachment(att.id, {
        status: 'ready', isUploading: false,
        attachmentId: data.id,
        name: data.originalName || att.file.name,
        contentType: data.mimetype || att.contentType,
        url: data.url,
      });
    } catch (err) {
      patchAttachment(att.id, {
        status: 'failed', isUploading: false, errorReason: 'upload',
        errorMessage: err instanceof Error ? err.message : String(err),
      });
    }
  };
  const addFiles = (files: File[]) => {
    if (files.length === 0) return;
    const verdict = judgeAttachmentBatch(
      attachmentsRef.current.filter(att => att.status !== 'failed'),
      files.map(file => ({ file, name: file.name, sizeBytes: file.size })),
    );
    const card = (
      file: File, failed?: PendingAttachment['errorReason'],
    ): PendingAttachment => ({
      id: `side-${crypto.randomUUID()}`,
      file, name: file.name,
      contentType: file.type || 'application/octet-stream',
      sizeBytes: file.size,
      isUploading: !failed,
      status: failed ? 'failed' : 'uploading',
      errorReason: failed,
      previewUrl: file.type.startsWith('image/')
        && typeof URL.createObjectURL === 'function'
        ? URL.createObjectURL(file) : undefined,
    });
    const accepted = verdict.accepted.map(({ file }) => card(file));
    setAttachments(prev => [
      ...prev,
      ...accepted,
      ...verdict.rejected.map(({ file: candidate, reason }) =>
        card(candidate.file, reason)),
    ]);
    accepted.forEach(att => { void transferAttachment(att); });
  };
  const removeFile = (id: string) => {
    const att = attachmentsRef.current.find(entry => entry.id === id);
    if (att?.previewUrl?.startsWith('blob:')) {
      URL.revokeObjectURL(att.previewUrl);
    }
    setAttachments(prev => prev.filter(entry => entry.id !== id));
  };
  const retryFile = (id: string) => {
    const att = attachmentsRef.current.find(entry => entry.id === id);
    if (!att || att.status !== 'failed') return;
    if (att.referencePath) {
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
    if (verdict.rejected.length) {
      patchAttachment(id, { errorReason: verdict.rejected[0].reason });
      return;
    }
    void transferAttachment(att);
  };
  const seenMentionFilesRef = useRef<Set<string>>(new Set());
  const handleMentionFilesChange = (referencePaths: string[]) => {
    // Only a previously reported mention deletes its card by
    // disappearing; a restored card survives later keystrokes.
    const { removed, nextSeen } = mentionReferenceSync(
      seenMentionFilesRef.current, referencePaths);
    seenMentionFilesRef.current = nextSeen;
    setAttachments(prev => {
      const kept = prev.filter(att => !att.referencePath
        || !removed.includes(att.referencePath));
      const added: PendingAttachment[] = [];
      for (const referencePath of referencePaths) {
        if (kept.some(att => att.referencePath === referencePath)
            || added.some(att => att.referencePath === referencePath)) {
          continue;
        }
        const mention = (fileMentions ?? []).find(
          entry => entry.id === referencePath);
        // References count toward the cap: over it, a failed
        // card with the reason, never a silent admit/drop.
        const fits = referenceFitsCap([...kept, ...added]);
        added.push({
          id: `ref-${referencePath}`,
          name: mention?.label
            ?? referencePath.split('/').pop() ?? referencePath,
          contentType: 'application/octet-stream',
          referencePath, isUploading: false,
          status: fits ? 'ready' : 'failed',
          ...(fits ? {} : { errorReason: 'too-many' as const }),
        });
      }
      return [...kept, ...added];
    });
  };

  useEffect(() => {
    const list = listRef.current;
    if (list) list.scrollTop = list.scrollHeight;
  }, [chat.messages, cloudApproval, cloudInquiry, localApproval]);

  const appendAssistant = (delta: string) =>
    onChatChange((prev) => {
      const messages = [...prev.messages];
      const last = messages[messages.length - 1];
      if (last?.role === 'assistant') {
        messages[messages.length - 1] = {
          ...last, content: last.content + delta,
        };
      } else {
        messages.push({ role: 'assistant', content: delta });
      }
      return { ...prev, messages };
    });

  const addFolder = async () => {
    if (!isLocal || !bridge?.pickLocalFolder) return;
    const path = await bridge.pickLocalFolder().catch(() => null);
    if (!path) return;
    if (bridge.checkLocalWorkspaceTrust) {
      const trust = await bridge.checkLocalWorkspaceTrust(path, true)
        .catch(() => null);
      if (!trust?.trusted) {
        setError(t('chat.side_chat.failed', { message: path }));
        return;
      }
    }
    const directories = chat.additionalDirectories.includes(path)
      ? chat.additionalDirectories
      : [...chat.additionalDirectories, path];
    onChatChange((prev) => ({ ...prev, additionalDirectories: directories }));
    if (chat.persisted && onDirectoriesChange) {
      try {
        await onDirectoriesChange(directories);
      } catch (err) {
        setError(t('chat.side_chat.failed', {
          message: err instanceof Error ? err.message : String(err),
        }));
      }
    }
  };

  const stop = () => {
    abortRef.current?.abort();
    if (localRequestRef.current) {
      void bridge?.cancelLocalChat(localRequestRef.current)
        .catch(() => undefined);
    }
  };

  /** Resolve/upload every attachment before the user message is
   *  appended: a reference or upload failure aborts with the
   *  draft intact and no phantom message in the flow. */
  const prepareCloudAttachments = async (
    pendingAttachments: PendingAttachment[],
  ): Promise<Array<{
    id: string; name: string; contentType: string; url: string;
  }>> => {
    const attachments: Array<{
      id: string; name: string; contentType: string; url: string;
    }> = [];
    for (const att of pendingAttachments) {
      if (att.attachmentId && att.url) {
        attachments.push({
          id: att.attachmentId, name: att.name,
          contentType: att.contentType, url: att.url,
        });
        continue;
      }
      // Cloud @ references read the bound-repository file at send
      // time and upload through the same owner-bound path as a
      // picked file — identical to the main composer.
      let file = att.file;
      try {
        if (att.referencePath?.startsWith('repo:')) {
          if (!resolveCloudReference) {
            throw new Error(t('chat.local.panes.cloud_files_unavailable'));
          }
          file = (await resolveCloudReference(
            att.referencePath.slice('repo:'.length))).file;
          const othersBytes = pendingAttachments.reduce(
            (sum, entry) => entry.id === att.id
              ? sum : sum + (entry.sizeBytes ?? 0), 0);
          if (othersBytes + file.size > MAX_MESSAGE_ATTACHMENT_BYTES) {
            throw new Error(
              'Referenced file exceeds the per-message attachment limit.');
          }
        }
        if (!file) throw new Error(att.name);
        const formData = new FormData();
        formData.append('file', file);
        const data = await transport.api.post<any>('/api/upload', formData);
        attachments.push({
          id: data.id,
          name: data.originalName || file.name,
          contentType: data.mimetype || file.type
            || 'application/octet-stream',
          url: data.url,
        });
      } catch (err) {
        if (att.referencePath) {
          throw Object.assign(
            err instanceof Error ? err : new Error(String(err)),
            { referencePath: att.referencePath });
        }
        throw err;
      }
    }
    return attachments;
  };

  const sendCloud = async (
    sessionId: string, prompt: string,
    attachments: Array<{
      id: string; name: string; contentType: string; url: string;
    }>,
    pendingSkillName: string | undefined,
    searchMode: boolean, knowledgeMode: boolean,
  ) => {
    const controller = new AbortController();
    abortRef.current = controller;
    const response = await transport.fetch('/api/chat', {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        ...(token && token !== 'cookie'
          ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({
        // Only the new question rides the request; the server loads
        // this side chat's own history from its session row.
        messages: [{
          id: `${sessionId}-${Date.now()}`,
          role: 'user',
          parts: [
            ...(pendingSkillName
              ? [{ type: 'skill', name: pendingSkillName, provider: 'ocean' }]
              : []),
            { type: 'text', text: prompt },
          ],
          ...(attachments.length
            ? { experimental_attachments: attachments } : {}),
        }],
        modelId: wireModelId(selectedModelId),
        reasoningEffort,
        sessionId,
        search: searchMode,
        knowledge: knowledgeMode,
      }),
    });
    if (!response.ok || !response.body) {
      throw new Error(`HTTP ${response.status}`);
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    const consume = (line: string) => {
      const chunk = parseSideChatChunk(line);
      if (chunk.textDelta) appendAssistant(chunk.textDelta);
      if (chunk.toolName) setToolName(chunk.toolName);
      if (chunk.approval !== undefined) {
        setCloudApproval(chunk.approval);
        setInteractionState('idle');
      }
      if (chunk.inquiry !== undefined) {
        setCloudInquiry(chunk.inquiry);
        setInteractionState('idle');
      }
      if (chunk.error) throw new Error(chunk.error);
    };
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) consume(line);
    }
    if (buffer) consume(buffer);
  };

  const sendLocal = async (
    history: SideChatMessage[], prompt: string,
    pendingAttachments: PendingAttachment[],
    pendingSkillName: string | undefined,
    searchMode: boolean, knowledgeMode: boolean,
  ) => {
    if (!bridge) throw new Error('Local bridge unavailable');
    if (!parentSessionId) throw new Error('No main session');
    const attachments = await Promise.all(
      pendingAttachments.map(async (att) => att.referencePath
        ? {
            name: att.name, mediaType: att.contentType,
            referencePath: att.referencePath,
          }
        : {
            name: att.name,
            mediaType: att.contentType,
            dataBase64: await fileToBase64(att.file!),
          }));
    let localError: string | null = null;
    let localReferencePath: string | undefined;
    const requestId = `side-${crypto.randomUUID()}`;
    localRequestRef.current = requestId;
    const unsubscribe = bridge.onLocalChatEvent(({ requestId: id, event }) => {
      if (id !== requestId) return;
      if (event.type === 'text') appendAssistant(event.delta);
      else if (event.type === 'tool' && event.phase === 'call') {
        setToolName(event.name);
      } else if (event.type === 'approval-request') {
        setLocalApproval({
          requestId,
          approvalId: event.approvalId,
          toolName: event.toolName,
          input: event.input,
          expiresAt: event.expiresAt,
          planReview: event.planReview,
          workspacePath: event.workspacePath,
          rulePattern: event.rulePattern,
          classifierNotice: event.classifierNotice,
          permissionNotice: event.permissionNotice,
        });
      } else if (event.type === 'rewind-warning') {
        setRewindWarnings(previous => {
          const entry = {
            turnIndex: event.turnIndex, status: event.status,
          };
          const existing = previous.findIndex(
            warning => warning.turnIndex === event.turnIndex);
          return existing >= 0
            ? previous.map((warning, index) =>
              index === existing ? entry : warning)
            : [...previous, entry];
        });
      } else if (event.type === 'error') {
        localError = event.message;
        localReferencePath = event.referencePath;
        if (!event.referencePath) {
          setError(t('chat.side_chat.failed', { message: event.message }));
          onChatChange((prev) => ({
            ...prev,
            messages: [...prev.messages, {
              role: 'assistant' as const, content: event.message,
              error: event.message,
            }],
          }));
        }
      }
    });
    try {
      await bridge.localChat({
        requestId,
        prompt,
        // Stored side-chat record is the history when persisted;
        // wire copy only seeds a new chat, bounded to host limits.
        history: chat.persisted ? undefined
          : history.slice(-200).map(({ role, content, skillName }) => ({
              role, content: content.slice(0, 200_000),
              ...(skillName ? { skillName } : {}),
            })),
        // The side chat's own persisted local session, owned by the
        // main session — never an orphan, never the main history.
        sessionId: chat.id,
        parentSessionId,
        workspace: workspacePath,
        permissionMode,
        modelId: wireModelId(selectedModelId),
        reasoningEffort: reasoningEffort as
          'low' | 'high' | 'max' | undefined,
        attachments: attachments.length ? attachments : undefined,
        additionalDirectories: chat.additionalDirectories.length
          ? chat.additionalDirectories : undefined,
        skillName: pendingSkillName,
        webSearch: searchMode,
        knowledge: knowledgeMode,
        // Side chats never read memory, documents only.
        memoryEnabled: false,
      });
    } finally {
      unsubscribe();
      localRequestRef.current = null;
      setLocalApproval(null);
    }
    // The bridge resolves on the terminal error event; surface it
    // as a failure so the draft/queue handling sees the truth.
    if (localError) {
      throw Object.assign(new Error(localError),
        localReferencePath ? { referencePath: localReferencePath } : {});
    }
  };

  interface SideSnapshot {
    text: string;
    attachments: PendingAttachment[];
    skill: { name: string; provider: string; desc?: string } | null;
    search: boolean;
    knowledge: boolean;
  }
  const online = useConnectivity();
  const sendQueue = useSendQueue(
    running, `side:${chat.id}`, null, !online);
  const sendRef = useRef<
    (snapshot?: SideSnapshot) => Promise<boolean>
  >(async () => false);

  const clearChat = async (): Promise<boolean> => {
    try {
      await onClearChat();
      setError(null);
      setEditingIndex(null);
      setEditError(null);
      return true;
    } catch (err) {
      setError(t('chat.side_chat.failed', {
        message: err instanceof Error ? err.message : String(err),
      }));
      return false;
    }
  };
  const clearChatRef = useRef(clearChat);
  clearChatRef.current = clearChat;
  const requestClear = () => {
    if (running) {
      if (!sendQueue.enqueue('/clear', () => clearChatRef.current())) {
        setError(t('chat.queue.full'));
      }
      return;
    }
    void clearChat();
  };

  const send = async (snapshot?: SideSnapshot): Promise<boolean> => {
    if (composerDisabled) return false;
    if (!snapshot) {
      // System commands, one semantics with the main composer:
      // /clear clears this side chat (session and ownership
      // kept), never the main session; /prompt inserts the
      // template. The literal text never sends.
      // Handwritten commands take the menu path even with
      // attachment cards on the draft; the cards stay as draft.
      const command = parseSystemCommandText(input)
        ?? (selectedSkill?.name === 'clear'
          || selectedSkill?.name === 'prompt'
          ? selectedSkill.name : null);
      if (command === 'clear') {
        setInput('');
        if (selectedSkill?.name === 'clear') setSelectedSkill(null);
        requestClear();
        return true;
      }
      if (command === 'prompt') {
        if (selectedSkill?.name === 'prompt') setSelectedSkill(null);
        setInput(t('chat.slash.prompt_template'));
        return true;
      }
      if (attachments.some(att => att.status === 'uploading')) {
        setError(t('chat.attachment_uploading_notice'));
        return false;
      }
      if (attachments.some(att => att.status === 'failed')) {
        setError(t('chat.attachment_failed_notice'));
        return false;
      }
      if (!input.trim() && attachments.length === 0) return false;
      if (running || (!online && !isLocal)) {
        const queued: SideSnapshot = {
          text: input, attachments, skill: selectedSkill,
          search: isSearchMode, knowledge: isKnowledgeMode,
        };
        const label = queuedMessageLabel({
          text: queued.text,
          attachmentNames: queued.attachments.map(a => a.name),
        });
        if (!sendQueue.enqueue(
          label, () => sendRef.current(queued),
          { offlineOk: isLocal },
        )) {
          setError(t('chat.queue.full'));
          return false;
        }
        setInput('');
        setAttachments([]);
        setSelectedSkill(null);
        return true;
      }
    }
    const draft: SideSnapshot = snapshot ?? {
      text: input, attachments, skill: selectedSkill,
      search: isSearchMode, knowledge: isKnowledgeMode,
    };
    if (draft.attachments.some(att => att.status === 'uploading')) {
      setError(t('chat.attachment_uploading_notice'));
      return false;
    }
    if (draft.attachments.some(att => att.status === 'failed'
        && !(snapshot && att.errorReason === 'reference'))) {
      setError(t('chat.attachment_failed_notice'));
      return false;
    }
    const prompt = draft.text.trim()
      || t('chat.local.attachments_only_prompt');
    const pendingSkill = draft.skill;
    const history = chat.messages;
    setError(null);
    setToolName(null);
    setRunning(true);
    onChatChange((prev) => ({ ...prev, running: true }));
    try {
      // First question creates the persisted session; a failure here
      // leaves the draft and the typed question untouched.
      let sessionId = chat.sessionId;
      if (!isLocal && !sessionId) {
        sessionId = await onCreateSession(
          chat.title || sideChatTitle(prompt));
      }
      // Attachments resolve before the user message exists in
      // the flow: failure here is an abort, not a phantom turn.
      const prepared = isLocal
        ? null : await prepareCloudAttachments(draft.attachments);
      if (!snapshot) {
        setInput('');
        setAttachments([]);
        setSelectedSkill(null);
      }
      onChatChange((prev) => ({
        ...prev,
        sessionId: isLocal ? prev.id : sessionId,
        persisted: true,
        messagesLoaded: true,
        title: prev.title || sideChatTitle(prompt),
        messages: [...prev.messages, {
          role: 'user',
          content: prompt,
          attachmentNames: draft.attachments.map((att) => att.name),
          skillName: pendingSkill?.name,
        }],
      }));
      if (isLocal) {
        await sendLocal(history, prompt, draft.attachments,
          pendingSkill?.name, draft.search, draft.knowledge);
      } else {
        await sendCloud(sessionId!, prompt, prepared ?? [],
          pendingSkill?.name, draft.search, draft.knowledge);
      }
      draft.attachments.forEach(att => {
        if (att.previewUrl?.startsWith('blob:')) {
          URL.revokeObjectURL(att.previewUrl);
        }
      });
      return true;
    } catch (err) {
      // An @ reference abort marks its card failed and removes
      // the optimistic user message: the turn never happened.
      const referencePath = (err as { referencePath?: string })
        ?.referencePath;
      const marked = referencePath
        ? draft.attachments.map((att) =>
          att.referencePath === referencePath
            ? { ...att, status: 'failed' as const,
                errorReason: 'reference' as const,
                errorMessage: err instanceof Error
                  ? err.message : String(err) }
            : att)
        : draft.attachments;
      if (referencePath) {
        if (snapshot) snapshot.attachments = marked;
        onChatChange((prev) => {
          const index = prev.messages.map((message, i) => i)
            .reverse().find((i) =>
              prev.messages[i].role === 'user'
              && prev.messages[i].content === prompt);
          return index === undefined ? prev : {
            ...prev,
            messages: prev.messages.filter((_, i) => i !== index),
          };
        });
      }
      // A failed send eats nothing: the draft, attachments and
      // skill chip come back (a newer pick wins). A queued
      // snapshot reports failure to the queue instead, which
      // keeps the entry visible for retry/cancel.
      if (!snapshot) {
        setInput((previous) => previous || draft.text);
        for (const att of marked) {
          if (att.referencePath) {
            seenMentionFilesRef.current.delete(att.referencePath);
          }
        }
        setAttachments((previous) => [
          ...marked.filter(
            att => !previous.some(entry => entry.id === att.id)),
          ...previous,
        ]);
        if (pendingSkill) {
          setSelectedSkill((previous) => previous ?? pendingSkill);
        }
      }
      if (!(err instanceof Error && err.name === 'AbortError')) {
        const networkKind = classifyNetworkError(err, online);
        setError(networkKind
          ? t(`chat.reliability.error_${networkKind}`)
          : t('chat.side_chat.failed', {
            message: err instanceof Error ? err.message : String(err),
          }));
      }
      return false;
    } finally {
      setRunning(false);
      onChatChange((prev) => ({ ...prev, running: false }));
      setToolName(null);
      setCloudApproval(null);
      setCloudInquiry(null);
      abortRef.current = null;
    }
  };
  sendRef.current = send;

  /** Edit/retry resend: a new turn with the (edited) text and the
   *  original skill pick, queued behind a running turn like a
   *  composer send. Original attachments are not retained, and
   *  the editor says so instead of dropping them silently. */
  const resend = async (
    text: string, skillName?: string,
  ): Promise<boolean> => {
    const snapshot: SideSnapshot = {
      text, attachments: [],
      skill: skillName ? { name: skillName, provider: 'ocean' } : null,
      search: isSearchMode, knowledge: isKnowledgeMode,
    };
    if (running) {
      const queued = sendQueue.enqueue(
        queuedMessageLabel({ text }),
        () => sendRef.current(snapshot),
      );
      if (!queued) setError(t('chat.queue.full'));
      return queued;
    }
    return send(snapshot);
  };
  const retryLast = () => {
    const source = [...chat.messages].reverse()
      .find(message => message.role === 'user');
    if (source) void resend(source.content, source.skillName);
  };
  const submitEdit = async (index: number) => {
    const trimmed = editText.trim();
    if (!trimmed) {
      setEditError('empty');
      return;
    }
    const source = chat.messages[index];
    const sent = await resend(trimmed, source?.skillName);
    if (!sent) {
      setEditError('failed');
      return;
    }
    setEditingIndex(null);
    setEditText('');
    setEditError(null);
  };

  const decideCloud = async (
    status: 'approved' | 'denied',
    scope: 'once' | 'auto' | 'session' | 'persistent' = 'once',
    feedback?: string,
  ) => {
    if (!cloudApproval || interactionState === 'sending') return;
    setInteractionState('sending');
    try {
      await decideApproval(
        transport.api, cloudApproval, status, scope, feedback);
      setInteractionState('idle');
    } catch {
      setInteractionState('error');
    }
  };

  const answerCloudInquiry = async (
    answers?: Record<string, string | string[]>,
  ) => {
    if (!cloudInquiry || interactionState === 'sending') return;
    setInteractionState('sending');
    try {
      const mode = answers?.mode;
      const rest = answers ? { ...answers } : undefined;
      if (rest) delete rest.mode;
      if (cloudInquiry.planReview
          && (mode === 'auto' || mode === 'manual' || mode === 'bypass')
          && cloudInquiry.interactionMode
          && mode !== cloudInquiry.interactionMode) {
        await selectPlanReviewMode(transport.api, cloudInquiry, mode);
      }
      await answerInquiry(transport.api, cloudInquiry, rest);
      setInteractionState('idle');
    } catch {
      setInteractionState('error');
    }
  };

  const answerLocal = (
    approved: boolean,
    options?: {
      feedback?: string;
      mode?: 'manual' | 'auto' | 'bypass';
      ruleScope?: 'session' | 'persistent';
      inquiryResponse?: LocalInquiryResponse;
    },
  ) => {
    if (!localApproval) return;
    void bridge?.respondLocalApproval(
      localApproval.requestId, localApproval.approvalId, approved, options)
      .catch(() => undefined);
    setLocalApproval(null);
  };

  const localInquiry = localApproval
    ? localInquirySteps(localApproval.toolName, localApproval.input)
    : undefined;

  return (
    <div data-side-chat-pane data-side-chat-id={chat.id}
      className="flex h-full min-h-0 flex-col">
      <div ref={listRef} data-side-chat-messages
        className="min-h-0 flex-1 space-y-3 overflow-y-auto p-[18px]">
        {unavailable ? (
          <div data-side-chat-unavailable
            className="flex h-full flex-col items-center justify-center px-4 text-center">
            <MessagesSquare className="mb-3 size-6 text-muted-foreground" />
            <p className="text-sm font-medium">
              {t('chat.side_chat.empty_title')}
            </p>
            <p className="mt-1 max-w-72 text-sm text-muted-foreground">
              {t('chat.side_chat.no_parent')}
            </p>
          </div>
        ) : loading ? (
          <p data-side-chat-loading
            className="px-2 pt-6 text-center text-sm text-muted-foreground">
            {t('chat.side_chat.loading')}
          </p>
        ) : chat.loadError ? (
          <div data-side-chat-load-error className="px-2 pt-6 text-center">
            <p role="alert" className="text-sm text-status-warning">
              {t('chat.side_chat.load_failed', { message: chat.loadError })}
            </p>
            {onRetryLoad && (
              <button type="button" onClick={onRetryLoad}
                className="mt-2 rounded-lg bg-muted px-3 py-1.5 text-sm hover:bg-foreground/5">
                {t('chat.side_chat.retry')}
              </button>
            )}
          </div>
        ) : chat.messages.length === 0 ? (
          <div data-side-chat-empty
            className="flex h-full flex-col items-center justify-center px-4 text-center">
            <MessagesSquare className="mb-3 size-6 text-muted-foreground" />
            <p className="text-sm font-medium">
              {t('chat.side_chat.empty_title')}
            </p>
            <p className="mt-1 max-w-72 text-sm text-muted-foreground">
              {t('chat.side_chat.empty')}
            </p>
          </div>
        ) : null}
        {chat.messages.map((message, index) => (
          <div key={index}
            className={message.role === 'user'
              ? 'group/message ml-8 rounded-2xl bg-muted px-3 py-2 text-sm'
              : 'mr-2 px-1 text-sm'}>
            {editingIndex === index ? (
              <div className="space-y-2" data-side-chat-edit>
                <textarea
                  value={editText}
                  onChange={(e) => setEditText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                      e.preventDefault();
                      void submitEdit(index);
                    }
                    if (e.key === 'Escape') {
                      setEditingIndex(null);
                      setEditError(null);
                    }
                  }}
                  autoFocus
                  rows={Math.min(6, editText.split('\n').length + 1)}
                  className="w-full rounded-xl border border-border bg-card px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-primary/30"
                />
                {message.attachmentNames
                  && message.attachmentNames.length > 0 && (
                  <p role="note" className="text-[11px] text-status-warning">
                    {t('chat.edit.attachments_not_carried')}
                  </p>
                )}
                {editError && (
                  <p role="alert" className="text-[11px] font-medium text-status-danger">
                    {t(editError === 'empty'
                      ? 'chat.edit.empty' : 'chat.edit.failed')}
                  </p>
                )}
                <div className="flex items-center justify-end gap-2">
                  <button type="button"
                    onClick={() => {
                      setEditingIndex(null);
                      setEditError(null);
                    }}
                    className="rounded-lg px-3 py-1 text-xs font-medium text-muted-foreground hover:bg-card">
                    {t('common.cancel')}
                  </button>
                  <button type="button"
                    onClick={() => void submitEdit(index)}
                    className="rounded-lg bg-primary px-3 py-1 text-xs font-medium text-primary-foreground">
                    {t('chat.edit.save')}
                  </button>
                </div>
              </div>
            ) : (
              <>
                {message.role === 'assistant' && message.parts?.length
                  ? (() => {
                    const parts = localTurnsToMessages(chat.id, [message])[0].parts;
                    const turnStreaming = running
                      && index === chat.messages.length - 1;
                    return groupToolParts(
                      parts,
                      (part: any) => part.type === 'tool-invocation',
                    ).map((group, groupIndex) => group.kind === 'tools'
                      ? (
                        <ToolActivity
                          key={groupIndex}
                          parts={group.parts}
                          t={t}
                          isStreaming={turnStreaming}
                          getLocalizedName={(name: string, fallback?: string) =>
                            fallback || name}
                          sendMessage={async (msg: any) => {
                            if (msg?.content) await resend(String(msg.content));
                          }}
                          setPreviewAttachment={() => undefined}
                        />
                      )
                      : group.part.type === 'text'
                        ? <ChatMarkdown key={groupIndex} text={String(group.part.text ?? '')} />
                        : group.part.type === 'reasoning'
                          && String(group.part.text ?? '').trim()
                          ? (
                            <ReasoningBlock
                              key={groupIndex}
                              text={String(group.part.text).trim()}
                              isStreaming={isActiveReasoningPart(
                                parts, group.start, turnStreaming)}
                              t={t}
                            />
                          )
                          : null);
                  })()
                  : message.role === 'assistant'
                    ? <ChatMarkdown text={message.content} />
                    : <p className="whitespace-pre-wrap">{message.content}</p>}
                {message.attachmentNames
                  && message.attachmentNames.length > 0 && (
                  <p className="mt-1 text-xs text-muted-foreground">
                    {message.attachmentNames.join(', ')}
                  </p>
                )}
                <div className="mt-1 flex items-center gap-1">
                  {message.role === 'user' && !composerDisabled && (
                    <button type="button" data-side-chat-edit-entry
                      aria-label={t('common.edit')}
                      onClick={() => {
                        setEditingIndex(index);
                        setEditText(message.content);
                        setEditError(null);
                      }}
                      className="rounded-md p-1 text-muted-foreground opacity-0 transition-opacity hover:bg-card group-hover/message:opacity-100 focus-visible:opacity-100">
                      <Pencil className="h-3.5 w-3.5" />
                    </button>
                  )}
                  {message.role === 'assistant' && message.error
                    && index === chat.messages.length - 1 && (
                    <button type="button" data-side-chat-retry
                      onClick={retryLast}
                      className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs font-semibold text-status-danger hover:bg-status-danger-tint/10">
                      <RotateCcw className="h-3.5 w-3.5" />
                      {t('common.retry')}
                    </button>
                  )}
                </div>
              </>
            )}
          </div>
        ))}
        {toolName && running && (
          <p className="px-1 text-xs text-muted-foreground">
            {t('chat.side_chat.tool_running', { name: toolName })}
          </p>
        )}
        {cloudInquiry && !cloudApproval && (
          <div data-side-chat-inquiry>
            {cloudInquiry.planReview ? (
              <PlanReviewCard plan={cloudInquiry.planReview} t={t}
                submit={async (answers) => answerCloudInquiry(answers)} />
            ) : (
              <InquiryWizardCard
                skillName={t('chat.run_inquiry.title')}
                description={cloudInquiry.description}
                inquiries={cloudInquiry.inquiries}
                onComplete={(answers) => void answerCloudInquiry(answers)}
                onCancel={() => void answerCloudInquiry()}
              />
            )}
            {interactionState === 'error' && (
              <p role="alert" className="mt-2 text-xs text-destructive">
                {t('chat.run_inquiry.error')}
              </p>
            )}
          </div>
        )}
        {cloudApproval && (
          <div data-side-chat-approval>
            <ApprovalCard
              requestId={cloudApproval.id}
              toolName={cloudApproval.toolName}
              args={cloudApproval.args}
              status="pending"
              rulePattern={cloudApproval.rulePattern}
              ruleUnavailableScopes={cloudApproval.forcedConfirmation ? ['auto', 'session', 'persistent'] : cloudApproval.rulePattern ? [] : ['persistent']}
              submitting={interactionState === 'sending'}
              responseError={interactionState === 'error'}
              onApprove={(note) => void decideCloud('approved', 'once', note)}
              onApproveAuto={(note) => {
                void decideCloud('approved', 'auto', note);
                onPermissionModeChange?.('auto');
              }}
              onApproveAlways={(scope, note) =>
                void decideCloud('approved', scope, note)}
              expiresAt={cloudApproval.expiresAt}
              expiredLabel={t('chat.run_approval.expired')}
              onReject={(feedback) =>
                void decideCloud('denied', 'once', feedback)}
              className="mt-0 max-w-none shadow-none"
            />
          </div>
        )}
        {localApproval && (
          <div data-side-chat-approval>
            {localInquiry ? (
              <InquiryWizardCard
                skillName={t('chat.run_inquiry.title')}
                inquiries={localInquiry}
                onComplete={(answers) => answerLocal(true, {
                  inquiryResponse: { status: 'answered', answers },
                })}
                onCancel={() => answerLocal(true, {
                  inquiryResponse: { status: 'dismissed' },
                })}
              />
            ) : localApproval.planReview ? (
              <PlanReviewCard plan={localApproval.planReview} t={t}
                submit={async (answers) => {
                  if (!answers) answerLocal(false);
                  else if (answers.decision === 'revise') {
                    answerLocal(true, { feedback: answers.feedback });
                  } else {
                    answerLocal(true, {
                      mode: answers.mode === 'manual'
                        || answers.mode === 'bypass'
                        ? answers.mode : 'auto',
                    });
                  }
                }} />
            ) : (
              <ApprovalCard
                requestId={localApproval.approvalId}
                toolName={localApproval.toolName}
                args={localApproval.input
                  && typeof localApproval.input === 'object'
                  ? localApproval.input as Record<string, unknown>
                  : undefined}
                status="pending"
                workspacePath={localApproval.workspacePath}
                classifierNotice={localApproval.classifierNotice}
                permissionNotice={localApproval.permissionNotice}
                rulePattern={localApproval.rulePattern}
                ruleUnavailableScopes={localApproval.rulePattern
                  ? [] : ['session', 'persistent']}
                expiresAt={localApproval.expiresAt}
                expiredLabel={t('chat.local.approval_expired')}
                onApprove={(note) => answerLocal(true, { feedback: note })}
                onApproveAuto={(note) => {
                  answerLocal(true, { feedback: note, mode: 'auto' });
                  onPermissionModeChange?.('auto');
                }}
                onApproveAlways={(ruleScope, note) =>
                  answerLocal(true, { ruleScope, feedback: note })}
                onReject={(feedback) => answerLocal(false, { feedback })}
                className="mt-0 max-w-none shadow-none"
              />
            )}
          </div>
        )}
        {rewindWarnings.map((warning) => (
          <div
            key={warning.turnIndex}
            className="rounded-md border border-status-warning/40 bg-status-warning/10 px-3 py-2 text-sm text-status-warning"
            role="status"
          >
            {t('chat.rewind.capture_warning', {
              turn: warning.turnIndex + 1,
              status: t(warning.status === 'partial'
                ? 'chat.rewind.capture_partial'
                : 'chat.rewind.capture_failed'),
            })}
          </div>
        ))}
        {error && (
          <div role="alert" className="flex items-center gap-2 px-1">
            <p className="min-w-0 flex-1 text-xs text-status-warning">
              {error}
            </p>
            {chat.messages.some(
              message => message.role === 'user') && (
              <button type="button" data-side-chat-retry
                onClick={retryLast}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-md px-2 py-1 text-xs font-semibold text-status-danger hover:bg-status-danger-tint/10">
                <RotateCcw className="h-3.5 w-3.5" />
                {t('common.retry')}
              </button>
            )}
          </div>
        )}
      </div>

      {chat.additionalDirectories.length > 0 && (
        <div className="flex shrink-0 flex-wrap gap-1 px-3.5 pb-1 text-xs text-muted-foreground">
          <span data-side-chat-folders
            className="rounded-full bg-muted px-2 py-0.5">
            {t('chat.side_chat.folders', {
              count: chat.additionalDirectories.length,
            })}
          </span>
        </div>
      )}

      {/* The main chat composer itself, embedded in the pane: same
          box, "+" menu, slash/@ completion, voice, send/stop and
          permission/model context bar. Environment/folder/branch
          pickers hide as they do in the main composer after the
          first message — the side chat is bound to the main
          session's environment and workspace. No memory switch:
          side chats never read or write memory. */}
      <div data-side-chat-composer className="shrink-0 px-3.5 pb-3.5">
        <ChatInput
          embedded
          client={transport.api}
          composerDisabled={composerDisabled}
          composerDisabledPlaceholder={composerDisabledPlaceholder}
          composerPlaceholder={chat.messages.length === 0
            ? t('chat.placeholder_new')
            : t('chat.placeholder_reply')}
          localEnvironment={isLocal}
          environment={isLocal ? 'local' : 'cloud'}
          localInput={input}
          setLocalInput={setInput}
          selectedSkill={selectedSkill}
          setSelectedSkill={setSelectedSkill}
          attachments={attachments}
          addFiles={addFiles}
          removeFile={removeFile}
          retryFile={retryFile}
          onSystemCommand={(command) => {
            if (command === 'clear') requestClear();
          }}
          queuedMessages={sendQueue.items}
          queuedWaitingNetwork={!online && !isLocal}
          onCancelQueued={sendQueue.cancel}
          onRetryQueued={sendQueue.retry}
          fileMentions={fileMentions}
          fileMentionsTruncated={fileMentionsTruncated}
          setPreviewAttachment={onPreviewAttachment}
          onMentionFilesChange={handleMentionFilesChange}
          isModelDropdownOpen={isModelDropdownOpen}
          setIsModelDropdownOpen={setIsModelDropdownOpen}
          isSearchMode={isSearchMode}
          setIsSearchMode={setIsSearchMode}
          isKnowledgeMode={isKnowledgeMode}
          setIsKnowledgeMode={setIsKnowledgeMode}
          onFormSubmit={() => void send()}
          handleStop={stop}
          isLoading={running}
          models={models}
          selectedModelId={selectedModelId}
          setSelectedModelId={onModelChange}
          reasoningEffort={reasoningEffort}
          onReasoningEffortChange={onReasoningEffortChange}
          textAreaRef={textAreaRef}
          t={t}
          lastUserMessage={[...chat.messages].reverse()
            .find((message) => message.role === 'user')?.content}
          onMainTabChange={onMainTabChange}
          onOpenProject={onOpenProject}
          localSandbox={isLocal ? localSandbox : undefined}
          initialPermissionMode={permissionMode}
          onPermissionModeChange={onPermissionModeChange}
          workspacePath={workspacePath}
          localSkills={isLocal ? localSkills : undefined}
          skillsError={isLocal ? skillsError : undefined}
          onAddFolder={isLocal && bridge?.pickLocalFolder
            ? () => void addFolder() : undefined}
        />
      </div>
    </div>
  );
}
