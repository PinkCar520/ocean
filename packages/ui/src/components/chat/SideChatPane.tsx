import React, { useEffect, useRef, useState } from 'react';
import { MessagesSquare } from 'lucide-react';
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
  answerInquiry, decideApproval, formatApprovalCountdown,
  selectPlanReviewMode,
} from '../../lib/run-interaction';
import { wireModelId } from '../../lib/model-selection';
import {
  localInquirySteps, type LocalClassifierNotice,
  type LocalInquiryResponse, type LocalSessionBridge,
} from '../../lib/local-session';
import type { ChatTransport } from '../../lib/chat-host';

type Translate = (key: string, options?: any) => string;

export interface SideChatPaneProps {
  /** The one side chat this pane instance shows (DESIGN.md §5.2):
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
 * Side chat pane (DESIGN.md §5.2): one independent persisted session
 * owned by the main session, local and cloud under the same rules.
 * The first question creates the session (empty drafts never become
 * rows); turns run in the side chat's own history with the main
 * session's current permission mode and no memory. Tool approvals
 * and questions render as the system approval/inquiry cards on both
 * surfaces — stream chunks are never dropped.
 *
 * The composer is the main chat's ChatInput itself (DESIGN.md §5.2):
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
  knowledge, localSkills, skillsError, localSandbox,
  onMainTabChange, onOpenProject, readOnly = false, t,
}: SideChatPaneProps) {
  const [input, setInput] = useState('');
  const [attachments, setAttachments] =
    useState<Array<{ id: string; name: string; file: File }>>([]);
  const [selectedSkill, setSelectedSkill] =
    useState<{ name: string; provider: string; desc?: string } | null>(null);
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

  const sendCloud = async (
    sessionId: string, prompt: string, pendingFiles: File[],
    pendingSkillName: string | undefined,
  ) => {
    const attachments: Array<{
      id: string; name: string; contentType: string; url: string;
    }> = [];
    for (const file of pendingFiles) {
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
    }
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
        search: isSearchMode,
        knowledge: isKnowledgeMode,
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
    history: SideChatMessage[], prompt: string, pendingFiles: File[],
    pendingSkillName: string | undefined,
  ) => {
    if (!bridge) throw new Error('Local bridge unavailable');
    if (!parentSessionId) throw new Error('No main session');
    const attachments = await Promise.all(pendingFiles.map(async (file) => ({
      name: file.name,
      mediaType: file.type || 'application/octet-stream',
      dataBase64: await fileToBase64(file),
    })));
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
        setError(t('chat.side_chat.failed', { message: event.message }));
      }
    });
    try {
      await bridge.localChat({
        requestId,
        prompt,
        history: history.map(({ role, content }) => ({ role, content })),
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
        webSearch: isSearchMode,
        knowledge: isKnowledgeMode,
      });
    } finally {
      unsubscribe();
      localRequestRef.current = null;
      setLocalApproval(null);
    }
  };

  const send = async () => {
    if (running || composerDisabled) return;
    const prompt = input.trim();
    const pendingSkill = selectedSkill;
    // Slash commands keep the side chat's semantics under the shared
    // composer: /clear clears this side chat (session and ownership
    // kept), never the main session. /prompt mirrors the main
    // composer — executed by the Gateway on cloud, explained instead
    // of silently dropped on local.
    if (pendingSkill?.name === 'clear') {
      setInput('');
      setSelectedSkill(null);
      await clearChat();
      return;
    }
    if (pendingSkill?.name === 'prompt' && isLocal) {
      setError(t('chat.local.slash_unavailable'));
      return;
    }
    if (!prompt && attachments.length === 0) return;
    const history = chat.messages;
    const pendingFiles = attachments.map((entry) => entry.file);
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
      setInput('');
      setAttachments([]);
      setSelectedSkill(null);
      onChatChange((prev) => ({
        ...prev,
        sessionId: isLocal ? prev.id : sessionId,
        persisted: true,
        messagesLoaded: true,
        title: prev.title || sideChatTitle(prompt),
        messages: [...prev.messages, {
          role: 'user',
          content: prompt,
          attachmentNames: pendingFiles.map((file) => file.name),
        }],
      }));
      if (isLocal) {
        await sendLocal(history, prompt, pendingFiles, pendingSkill?.name);
      } else {
        await sendCloud(sessionId!, prompt, pendingFiles, pendingSkill?.name);
      }
    } catch (err) {
      // A failed send keeps the skill chip selection (same as the
      // main composer) so resending needs no re-pick; a newer pick
      // made during the run wins.
      if (pendingSkill) {
        setSelectedSkill((previous) => previous ?? pendingSkill);
      }
      if (!(err instanceof Error && err.name === 'AbortError')) {
        setError(t('chat.side_chat.failed', {
          message: err instanceof Error ? err.message : String(err),
        }));
      }
    } finally {
      setRunning(false);
      onChatChange((prev) => ({ ...prev, running: false }));
      setToolName(null);
      setCloudApproval(null);
      setCloudInquiry(null);
      abortRef.current = null;
    }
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

  const clearChat = async () => {
    if (running) return;
    try {
      await onClearChat();
      setError(null);
    } catch (err) {
      setError(t('chat.side_chat.failed', {
        message: err instanceof Error ? err.message : String(err),
      }));
    }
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
              ? 'ml-8 rounded-2xl bg-muted px-3 py-2 text-sm'
              : 'mr-2 px-1 text-sm'}>
            {message.role === 'assistant'
              ? <ChatMarkdown text={message.content} />
              : <p className="whitespace-pre-wrap">{message.content}</p>}
            {message.attachmentNames && message.attachmentNames.length > 0 && (
              <p className="mt-1 text-xs text-muted-foreground">
                {message.attachmentNames.join(', ')}
              </p>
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
              ruleUnavailableScopes={cloudApproval.rulePattern ? [] : ['persistent']}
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
              countdownLabel={(seconds) => t(
                'chat.run_approval.countdown',
                { time: formatApprovalCountdown(seconds) })}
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
                rulePattern={localApproval.rulePattern}
                ruleUnavailableScopes={localApproval.rulePattern
                  ? [] : ['session', 'persistent']}
                expiresAt={localApproval.expiresAt}
                expiredLabel={t('chat.local.approval_expired')}
                countdownLabel={(seconds) => t(
                  'chat.run_approval.countdown',
                  { time: formatApprovalCountdown(seconds) })}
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
          <p role="alert" className="px-1 text-xs text-status-warning">
            {error}
          </p>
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
          hideContextPickers
          localInput={input}
          setLocalInput={setInput}
          selectedSkill={selectedSkill}
          setSelectedSkill={setSelectedSkill}
          attachments={attachments}
          addFiles={(added) => setAttachments((prev) => [
            ...prev,
            ...added.map((file) => ({
              id: crypto.randomUUID(), name: file.name, file,
            })),
          ].slice(0, 10))}
          removeFile={(id) => setAttachments((prev) =>
            prev.filter((entry) => entry.id !== id))}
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
