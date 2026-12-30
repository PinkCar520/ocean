import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowUp, FolderPlus, MessagesSquare, Mic, Paperclip, Plus, Puzzle,
  Slash, Square,
} from 'lucide-react';
import { cn } from '../../lib/utils';
import { UI_LAYER } from '../ui/layers';
import {
  CHAT_OVERLAY_ROW, CHAT_OVERLAY_SURFACE, OVERLAY_MENU_ROW,
} from '../ui/overlay-styles';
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
import { useInstalledSkills } from '../../lib/useInstalledSkills';
import { useVoiceInput } from '../../lib/useVoiceInput';
import {
  localInquirySteps, type LocalInquiryResponse,
  type LocalSessionBridge,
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
  selectedModelId: string;
  reasoningEffort?: string;
  token: string | null;
  transport: ChatTransport;
  search: boolean;
  knowledge: boolean;
  /** Host-discovered skills for local sessions; cloud lists installed. */
  localSkills?: Array<{ name: string; description: string }>;
  onManagePlugins?: () => void;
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
 */
export function SideChatPane({
  chat, onChatChange, parentSessionId, onCreateSession, onClearChat,
  onRetryLoad, onDirectoriesChange, isLocal, bridge, workspacePath,
  permissionMode,
  selectedModelId, reasoningEffort, token, transport, search,
  knowledge, localSkills, onManagePlugins, readOnly = false, t,
}: SideChatPaneProps) {
  const { installedSkills } = useInstalledSkills(transport.api);
  const skills = isLocal
    ? (localSkills ?? []).map((skill) => ({
        id: skill.name, name: skill.name, description: skill.description,
      }))
    : installedSkills;
  const [input, setInput] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [skillName, setSkillName] = useState<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [slashOpen, setSlashOpen] = useState(false);
  const [pluginsOpen, setPluginsOpen] = useState(false);
  const [pluginSearch, setPluginSearch] = useState(search);
  const [pluginKnowledge, setPluginKnowledge] = useState(knowledge);
  const voice = useVoiceInput({
    onResult: (text) => setInput((prev) =>
      prev ? `${prev} ${text}` : text),
    onError: () => setError(t('chat.side_chat.failed', {
      message: t('chat.side_chat.voice'),
    })),
  });
  const [running, setRunning] = useState(false);
  const [toolName, setToolName] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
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
  const menuRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const unavailable = !parentSessionId;
  const loading = chat.persisted && !chat.messagesLoaded && !chat.loadError;
  const composerDisabled = readOnly || unavailable || loading
    || Boolean(chat.loadError);

  useEffect(() => {
    if (!menuOpen) return;
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node
        && !menuRef.current?.contains(event.target)) setMenuOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [menuOpen]);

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
    setMenuOpen(false);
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
            ...(skillName
              ? [{ type: 'skill', name: skillName, provider: 'ocean' }]
              : []),
            { type: 'text', text: prompt },
          ],
          ...(attachments.length
            ? { experimental_attachments: attachments } : {}),
        }],
        modelId: wireModelId(selectedModelId),
        reasoningEffort,
        sessionId,
        search: pluginSearch,
        knowledge: pluginKnowledge,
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
        skillName: skillName ?? undefined,
        webSearch: pluginSearch,
        knowledge: pluginKnowledge,
      });
    } finally {
      unsubscribe();
      localRequestRef.current = null;
      setLocalApproval(null);
    }
  };

  const send = async () => {
    const prompt = input.trim();
    if ((!prompt && files.length === 0) || running || composerDisabled) {
      return;
    }
    const history = chat.messages;
    const pendingFiles = files;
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
      setFiles([]);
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
      if (isLocal) await sendLocal(history, prompt, pendingFiles);
      else await sendCloud(sessionId!, prompt, pendingFiles);
    } catch (err) {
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
    scope: 'once' | 'session' | 'persistent' = 'once',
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
    setMenuOpen(false);
    setSlashOpen(false);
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

  const menuRow = (
    id: string, icon: React.ReactNode, label: string,
    onSelect?: () => void, disabledReason?: string,
  ) => (
    <button key={id} type="button" role="menuitem"
      data-side-chat-menu={id} disabled={Boolean(disabledReason)}
      onClick={onSelect}
      className={cn(CHAT_OVERLAY_ROW, OVERLAY_MENU_ROW,
        'flex w-full items-center text-left text-foreground disabled:opacity-50')}>
      {icon}
      <span className="min-w-0 flex-1">
        <span className="block truncate">{label}</span>
        {disabledReason && (
          <span className="block text-xs text-muted-foreground">
            {disabledReason}
          </span>
        )}
      </span>
    </button>
  );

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
                className="mt-2 rounded-lg bg-muted px-3 py-1.5 text-sm hover:bg-muted/70">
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
              description={t('chat.run_approval.description')}
              args={cloudApproval.args}
              status="pending"
              approveLabel={t('chat.run_approval.approve')}
              submitting={interactionState === 'sending'}
              responseError={interactionState === 'error'}
              onApprove={() => void decideCloud('approved')}
              approveAlwaysLabel={t('chat.run_approval.approve_always')}
              approveRulePersistentLabel={
                t('chat.run_approval.approve_persistent')}
              approveAlwaysScopes={['persistent']}
              onApproveAlways={(scope) => void decideCloud('approved', scope)}
              rejectFeedbackLabel={t('chat.run_approval.feedback')}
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
                description={t('chat.local.approval')}
                args={localApproval.input
                  && typeof localApproval.input === 'object'
                  ? localApproval.input as Record<string, unknown>
                  : undefined}
                status="pending"
                approveLabel={t('chat.local.approval_once')}
                approveAlwaysLabel={t('chat.local.approval_always')}
                approveRuleSessionLabel={
                  t('chat.local.approval_rule_session')}
                approveRulePersistentLabel={
                  t('chat.local.approval_rule_persistent')}
                rejectFeedbackLabel={t('chat.local.approval_feedback')}
                expiresAt={localApproval.expiresAt}
                expiredLabel={t('chat.local.approval_expired')}
                countdownLabel={(seconds) => t(
                  'chat.local.approval_countdown', { seconds })}
                onApprove={() => answerLocal(true)}
                onApproveAlways={(ruleScope) =>
                  answerLocal(true, { ruleScope })}
                onReject={(feedback) => answerLocal(false, { feedback })}
                className="mt-0 max-w-none shadow-none"
              />
            )}
          </div>
        )}
        {error && (
          <p role="alert" className="px-1 text-xs text-status-warning">
            {error}
          </p>
        )}
      </div>

      {(skillName || files.length > 0
        || chat.additionalDirectories.length > 0) && (
        <div className="flex shrink-0 flex-wrap gap-1 px-3.5 pb-1 text-xs text-muted-foreground">
          {skillName && (
            <button type="button" onClick={() => setSkillName(null)}
              className="rounded-full bg-muted px-2 py-0.5">
              {t('chat.side_chat.skill_selected', { name: skillName })} ×
            </button>
          )}
          {files.map((file) => (
            <button key={file.name} type="button"
              onClick={() => setFiles((prev) =>
                prev.filter((entry) => entry !== file))}
              className="rounded-full bg-muted px-2 py-0.5">
              {file.name} ×
            </button>
          ))}
          {chat.additionalDirectories.length > 0 && (
            <span className="rounded-full bg-muted px-2 py-0.5">
              {t('chat.side_chat.folders', {
                count: chat.additionalDirectories.length,
              })}
            </span>
          )}
        </div>
      )}

      {readOnly && (
        <p className="shrink-0 px-1 pb-1 text-xs text-muted-foreground">
          {t('chat.side_chat.read_only')}
        </p>
      )}
      <div className="mx-3.5 mb-3.5 flex shrink-0 items-end gap-1 rounded-2xl border border-border bg-card px-2 py-1.5 shadow-sm">
        <div ref={menuRef} className="relative shrink-0">
          <button type="button" aria-haspopup="menu" aria-expanded={menuOpen}
            aria-label={t('chat.side_chat.add_context')}
            disabled={composerDisabled}
            onClick={() => setMenuOpen((open) => !open)}
            className="rounded-full p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40">
            <Plus className="size-4" />
          </button>
          {menuOpen && (
            <div role="menu" data-side-chat-plus-menu
              className={cn(UI_LAYER.popover, CHAT_OVERLAY_SURFACE,
                'absolute bottom-full left-0 mb-1 w-72 border p-1.5')}>
              {menuRow('files',
                <Paperclip className="size-4 shrink-0 text-muted-foreground" />,
                t('chat.side_chat.add_files'),
                () => {
                  setMenuOpen(false);
                  const picker = document.createElement('input');
                  picker.type = 'file';
                  picker.multiple = true;
                  picker.onchange = () => {
                    if (picker.files) {
                      setFiles((prev) => [...prev, ...picker.files!]
                        .slice(0, 10));
                    }
                  };
                  picker.click();
                })}
              {menuRow('folder',
                <FolderPlus className="size-4 shrink-0 text-muted-foreground" />,
                t('chat.side_chat.add_folder'),
                () => void addFolder(),
                isLocal && bridge?.pickLocalFolder
                  ? undefined
                  : t('chat.side_chat.add_folder_cloud_unavailable'))}
              {menuRow('slash',
                <Slash className="size-4 shrink-0 text-muted-foreground" />,
                t('chat.side_chat.slash_commands'),
                () => setSlashOpen((open) => !open))}
              {slashOpen && (
                <div className="max-h-48 overflow-y-auto pl-4">
                  {menuRow('slash-clear', null,
                    `/clear · ${t('chat.side_chat.slash_clear')}`,
                    () => void clearChat())}
                  {skills.length === 0 && (
                    <p className="px-2.5 py-1.5 text-xs text-muted-foreground">
                      {t('chat.side_chat.slash_none')}
                    </p>
                  )}
                  {skills.map((skill) => menuRow(
                    `slash-${skill.id}`, null, `/${skill.name}`,
                    () => {
                      setSkillName(skill.name);
                      setMenuOpen(false);
                      setSlashOpen(false);
                    }))}
                </div>
              )}
              {menuRow('plugins',
                <Puzzle className="size-4 shrink-0 text-muted-foreground" />,
                t('chat.side_chat.plugins'),
                () => setPluginsOpen((value) => !value))}
              {pluginsOpen && (
                <div className="pl-4">
                  {menuRow('plugin-search', null,
                    `${pluginSearch ? '✓ ' : ''}${t('chat.side_chat.plugin_search')}`,
                    () => setPluginSearch((value) => !value))}
                  {menuRow('plugin-knowledge', null,
                    `${pluginKnowledge ? '✓ ' : ''}${t('chat.side_chat.plugin_knowledge')}`,
                    () => setPluginKnowledge((value) => !value))}
                  {menuRow('plugin-manage', null,
                    t('chat.side_chat.manage_plugins'),
                    onManagePlugins
                      ? () => { setMenuOpen(false); onManagePlugins(); }
                      : undefined,
                    onManagePlugins
                      ? undefined
                      : t('chat.side_chat.plugins_unavailable'))}
                </div>
              )}
            </div>
          )}
        </div>
        <textarea value={input} rows={1}
          onChange={(event) => setInput(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey
                && !event.nativeEvent.isComposing) {
              event.preventDefault();
              void send();
            }
          }}
          placeholder={t('chat.side_chat.placeholder')}
          aria-label={t('chat.side_chat.placeholder')}
          disabled={composerDisabled}
          className="max-h-32 min-w-0 flex-1 resize-none bg-transparent px-1 py-1 text-sm outline-none" />
        <button type="button" data-side-chat-voice
          disabled={!voice.isSupported || composerDisabled}
          onClick={() => voice.toggle()}
          aria-label={t('chat.side_chat.voice')}
          title={t('chat.side_chat.voice')}
          className={`shrink-0 rounded-full p-2 hover:bg-muted disabled:opacity-40 ${voice.isRecording ? 'bg-muted text-status-danger' : 'text-muted-foreground'}`}>
          <Mic className="size-4" />
        </button>
        {running ? (
          <button type="button" onClick={stop}
            aria-label={t('chat.side_chat.stop')}
            className="shrink-0 rounded-full bg-muted p-2 text-foreground hover:bg-muted/70">
            <Square className="size-4" />
          </button>
        ) : (
          <button type="button" onClick={() => void send()}
            disabled={composerDisabled
              || (!input.trim() && files.length === 0)}
            aria-label={t('chat.side_chat.send')}
            className="shrink-0 rounded-full bg-muted p-2 text-foreground hover:bg-muted/70 disabled:opacity-40">
            <ArrowUp className="size-4" />
          </button>
        )}
      </div>
    </div>
  );
}
