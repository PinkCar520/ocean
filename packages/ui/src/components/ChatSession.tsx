'use client';

import React, { useEffect, useRef, useState, useCallback, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { SidebarToggleIcon } from './chat/SidebarToggleIcon';
import { HeaderIconButton } from './chat/HeaderIconButton';
import type { ReasoningEffort, WorkspaceSnapshot } from '@ocean/contracts';
import { useChatSession } from '../lib/useChatSession';
import {
  useChatInput, type ComposerSnapshot,
} from '../lib/useChatInput';
import { useSendQueue } from '../lib/useSendQueue';
import { useConnectivity } from '../lib/connectivity';
import {
  attentionStore, classifyNetworkError, consumePendingPrompt,
  PENDING_PROMPT_EVENT, reconnectDelay, shouldNotify,
} from '../lib/notification-reliability';
import { migratePersistedDraft } from '../lib/usePersistedDraft';
import {
  mentionReferenceSync, parseSystemCommandText, queuedMessageLabel,
  type MentionFileOption,
} from '../lib/composer';
import { ChatInput } from './chat/ChatInput';
import type { EnvironmentOption } from './chat/EnvironmentSelector';
import { InquiryWizardCard } from './InquiryWizardCard';
import { ChatMessageList } from './chat/ChatMessageList';
import { ConversationThumbnails } from './chat/ConversationThumbnails';
import { ConversationFind } from './chat/ConversationFind';
import { ConversationHeader } from './chat/ConversationHeader';
import type { ConversationSummary, CreateSessionStamps } from '../lib/useConversations';
import { derivePermissionMode } from '../lib/permission-mode';
import { isPlanningActive } from '../lib/plan-state';
import { useSessionUsage } from '../lib/useSessionUsage';
import { isAutoModelId } from '../lib/model-selection';
import { useSessionModes } from '../lib/useSessionModes';
import { getBranchMetadata, getSiblings } from '../lib/message-tree';
import { browserChatHost, type ChatHost } from '../lib/chat-host';

import { ArtifactViewer } from './ArtifactViewer';
import { EmptyState } from './chat/EmptyState';
import { CopyCodeButton, CodeBlock } from './chat/MarkdownConfig';

import { Ghost, Maximize2, Minimize2, Plus, X as CloseIcon } from 'lucide-react';
import { motion, AnimatePresence } from 'framer-motion';
import { useReducedMotion } from '../lib/useReducedMotion';
import { cn } from '../lib/utils';
import { UI_LAYER } from './ui/layers';
import { useSkillCatalog } from '../lib/useSkillCatalog';
import { UIRenderer } from './UIRenderer';
import { McpAppHost } from './McpAppHost';
import { parseMcpAppDescriptor } from '../lib/mcp-app-host';
import { callMcpAppTool } from '../lib/mcp-app-api';
import { cardActionToEvent, dispatchUiAction } from '../lib/ui-action';
import { RunInteractionPanel } from './chat/RunInteractionPanel';
import { WorkspaceBindingChip } from './chat/WorkspaceBindingChip';
import { WorkspaceTabs } from './chat/WorkspaceTabs';
import { ActivityPanel } from './chat/ActivityPanel';
import { NotificationCenter } from './chat/NotificationCenter';
import { ChangesPane } from './chat/ChangesPane';
import { TerminalPane } from './chat/TerminalPane';
import { terminalSessions } from '../lib/terminal-session';
import { SideChatPane } from './chat/SideChatPane';
import { BrowserPane } from './chat/BrowserPane';
import { SimulatorPane } from './chat/SimulatorPane';
import {
  deriveSources, estimateContextTokens, findEmptySideChatDraft,
  newSideChatDraft, parseConnectors, sideChatMessagesFromStored,
  type ConnectorStatus, type SideChat,
} from '../lib/activity-data';
import type { LocalPrStatus, LocalExternalEditor } from '../lib/local-session';
import {
  FilePane, type FilePaneLoader, type FileTabSummary,
} from './chat/FilePane';
import {
  hasIosProjectMarkers, matchWorkspaceShortcut, iosDetectionApplies, sideChatTabId,
  workspaceEntryKinds, workspaceShortcutAllowed,
  type WorkspaceTab, type WorkspaceTabKind,
} from '../lib/workspace-tabs';
import { CloudFilePane } from './chat/CloudFilePane';
import {
  aggregateChangesFiles,
  changesTotals as computeChangesTotals, diffCardEntriesFromMessages,
  gitSnapshotTotals, mergeChangesEntries, type GitChangesFileEntry,
} from '../lib/changes-pane';
import {
  activityPanelAvailable, conversationStarted,
  shouldResetSessionScopedState,
} from '../lib/session-scope';
import { saveSkillContent } from '../lib/skill-save';
import { ApprovalCard } from './ApprovalCard';
import { PlanReviewCard } from './chat/PlanReviewCard';
import { localInquirySteps, resolveSelectedWorkspacePath } from '../lib/local-session';
import { TodoBar } from './chat/TodoBar';
import { projectTodo } from '../lib/todo-projection';
import { localMeasurementRecord, reportTodoMeasurement, useServerTodo } from '../lib/useServerTodo';
import type {
  LocalRewindMode, LocalRewindPreview, LocalRewindTarget, LocalSessionBridge,
} from '../lib/local-session';
import {
  gitChangesSnapshotSchema, type GitChangesSnapshot,
} from '@ocean/contracts';
import { RewindDialog } from './chat/RewindDialog';
import { useLocalSession } from '../lib/useLocalSession';
import {
  countBranchNotFound, parseSessionBindingInit, sessionPath,
  type SessionBinding,
} from '../lib/workspace-binding';
import { useRunInteractions } from '../lib/useRunInteractions';
import { useMessageActions } from '../lib/useMessageActions';
import { useMessageSpeech } from '../lib/useMessageSpeech';
import { globalToast } from './GlobalToast';
import { useWorkspace } from '../contexts/WorkspaceContext';
import {
  Tooltip,
  TooltipTrigger,
  TooltipContent
} from './ui/tooltip';

export type WorkspaceHostHealth = 'signed-out' | 'starting' | 'online' | 'reconnecting' | 'unauthorized' | 'unavailable';

export interface ChatSessionProps {
  host?: ChatHost;
  sessionId: string | null;                  // URL 中的会话 ID（null = 新对话）
  initialMessages?: any[];                   // 从服务端拉取的历史消息
  models: any[];
  selectedModelId: string;
  setSelectedModelId: (id: string) => void;
  token: string | null;
  user: any;
  createSession: (
    workspacePath?: string,
    workspaceSnapshot?: WorkspaceSnapshot,
    stamps?: CreateSessionStamps,
  ) => Promise<string | null>; // 服务端创建新会话（盖权限档/环境章）
  onStreamFinished: (sessionId: string) => Promise<void>; // 流完成后刷新侧边栏
  onRenameConversation?: (id: string, title: string) => Promise<void>;
  conversation?: ConversationSummary;
  onDeleteConversation?: (id: string) => Promise<void>;
  onUpdateConversation?: (id: string, metadata: Pick<ConversationSummary, 'pinned' | 'projectId'>) => Promise<void>;
  getConversationLink?: (id: string) => string;
  reserveDesktopWindowControls?: boolean;
  alignSidebarToggleWithHeader?: boolean;
  reserveLeftSidebarToggle?: boolean;
  isLoadingHistory?: boolean;
  /** Server history read failed (docs/specs/session-reliability.md): banner + retry, never empty. */
  historyError?: boolean;
  onRetryHistory?: () => void;
  onMainTabChange?: (id: string) => void;
  onOpenProject?: (id: string) => void;
  /** 当前会话所属 Space（已有会话归属不变；新会话默认 work） */
  spaceId?: string;
  /** 当前 Session 绑定的本机目录（仅 Desktop Work 使用） */
  workspacePath?: string | null;
  workspacePaths?: string[];
  workspaceSnapshot?: WorkspaceSnapshot | null;
  workspaceSnapshots?: WorkspaceSnapshot[];
  workspaceHost?: { hostId?: string; health: WorkspaceHostHealth; name?: string };
  onWorkspacePathChange?: (
    path: string | undefined,
  ) => Promise<WorkspaceSnapshot | undefined> | WorkspaceSnapshot | undefined;
  canSelectWorkspaceFolder?: boolean;
  /** Desktop only: bridge to the local Core runtime; absent on Web. */
  localBridge?: LocalSessionBridge;
  t: (key: string, options?: any) => string;
  /** 权限模式初值（宿主传入） */
  initialPermissionMode?: string;
  navigation: {
    navigate: (path: string, options?: any) => void;
    pathname: string;
    state?: unknown;
    key?: string;
    clearState?: () => void;
  };
}

export function ChatSession({
  host = browserChatHost,
  sessionId,
  initialMessages = [],
  models,
  selectedModelId,
  setSelectedModelId,
  token,
  user,
  createSession,
  onStreamFinished,
  onRenameConversation,
  conversation,
  onDeleteConversation,
  onUpdateConversation,
  getConversationLink,
  reserveDesktopWindowControls,
  alignSidebarToggleWithHeader,
  reserveLeftSidebarToggle,
  isLoadingHistory,
  historyError,
  onRetryHistory,
  onMainTabChange,
  onOpenProject,
  spaceId,
  workspacePath,
  workspacePaths = [],
  workspaceSnapshot,
  workspaceSnapshots = [],
  workspaceHost,
  onWorkspacePathChange,
  canSelectWorkspaceFolder = false,
  localBridge,
  t,
  navigation,
  initialPermissionMode = 'auto',
}: ChatSessionProps) {
  const reducedMotion = useReducedMotion();
  const [externalEditors, setExternalEditors] = useState<LocalExternalEditor[]>([]);
  useEffect(() => {
    let active = true;
    setExternalEditors([]);
    void localBridge?.listLocalExternalEditors?.().then(editors => {
      if (active) setExternalEditors(editors);
    }).catch(() => undefined);
    return () => { active = false; };
  }, [localBridge]);
  const { activeProject } = useWorkspace();

  // Custom Hook: globally fetches & caches dynamic skill names
  const { getLocalizedName } = useSkillCatalog(host.transport.api);

  // 处理带有 autoSubmit 状态的跳转，将发送行为顺延到导航完成后进行
  const [isLocalThinking, setIsLocalThinking] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [findOpen, setFindOpen] = useState(false);
  const [findFocusRequest, setFindFocusRequest] = useState(0);
  const previousFindFocusRef = useRef<HTMLElement | null>(null);
  const closeFind = useCallback(() => {
    setFindOpen(false);
    previousFindFocusRef.current?.focus({ preventScroll: true });
  }, []);
  const userScrolledUpRef = useRef(false);
  const handledAutoSubmitKeyRef = useRef<string | null>(null);
  const navigate = navigation.navigate;

  // ── Session Configuration State ──
  const { isSearchMode, setIsSearchMode, isKnowledgeMode, setIsKnowledgeMode } = useSessionModes(host);
  // Refresh recovery: the session read carries the workspace binding.
  const [bindingInit, setBindingInit] = useState<{
    sessionId: string; binding: SessionBinding;
  } | null>(null);
  const [draftWorkspacePath, setDraftWorkspacePath] = useState<string | undefined>();
  const [draftWorkspaceSnapshot, setDraftWorkspaceSnapshot] = useState<WorkspaceSnapshot>();
  // Draft folder carried into the session it created, synchronously:
  // the server binding read lags the auto-submitted first message,
  // and without this the first local turn (and its branch pick)
  // would fall back to the first registered workspace.
  const [draftBoundWorkspace, setDraftBoundWorkspace] = useState<{
    sessionId: string; path: string;
  } | null>(null);
  const selectedWorkspacePath = resolveSelectedWorkspacePath({
    sessionId, workspacePath, draftWorkspacePath, draftBoundWorkspace,
  });
  const selectedWorkspaceSnapshot = sessionId
    ? workspaceSnapshot ?? undefined
    : draftWorkspaceSnapshot ?? workspaceSnapshots.find(snapshot =>
        snapshot.roots.some(root => root.role === 'primary' && root.path === selectedWorkspacePath),
      );
  const handleWorkspacePathChange = useCallback(async (path: string | undefined) => {
    const snapshot = await onWorkspacePathChange?.(path);
    setDraftWorkspacePath(path);
    setDraftWorkspaceSnapshot(snapshot);
  }, [onWorkspacePathChange]);
  // Permission single source of truth (#2): in-session selection, then
  // the mode stamped on the session row, then the settings default.
  const [selection, selectMode] = useState<{ scope: string; mode: string }>();
  const modeScope = JSON.stringify([user?.id, spaceId, sessionId]);
  const permissionMode = derivePermissionMode({
    selection: selection?.scope === modeScope ? selection.mode : undefined,
    conversationMode: conversation?.permissionMode,
    initialMode: initialPermissionMode,
  });
  const bindDraftMode = useCallback((id: string) => {
    if (!sessionId && selection?.scope === modeScope) {
      selectMode({ scope: JSON.stringify([user?.id, spaceId, id]), mode: selection.mode });
    }
  }, [sessionId, modeScope, selection, user?.id, spaceId]);
  // Memory controls (Anthropic shape): incognito is entered from the
  // ghost icon on a new chat (no session row is ever created, and the
  // conversation cannot be converted to a normal one — exiting
  // discards it). The per-chat memory switch lives in the composer
  // "+" menu, changeable only before the first message: it stamps
  // onto the new session row and is locked from then on.
  const [incognito, setIncognito] = useState(false);
  const [draftMemoryOff, setDraftMemoryOff] = useState(false);
  // Cloud draft repository (deviation 3): optional pick before the
  // first message, remembered here and bound atomically when sending
  // creates the session; no pick sends unbound, as before.
  const [draftRepository, setDraftRepository] = useState<{
    repositoryId: string; label?: string; branch?: string;
  } | null>(null);
  const sessionMemoryEnabled = conversation?.memoryEnabled !== false;
  // Local turns carry the same switch synthesis cloud derives
  // server-side: session stamp, draft pick, or incognito off means
  // rag_search reads documents only, never memory.
  const localMemoryEnabled = sessionMemoryEnabled && !draftMemoryOff
    && !(incognito && !sessionId);
  const [selectedReasoningEffort, setReasoningEffort] = useState<ReasoningEffort>();
  const selectedModel = models.find(model => model.id === selectedModelId);
  // Auto may route to a DeepSeek model off-peak, so the effort menu
  // stays available in both environments; each side applies it only
  // when the turn actually runs on DeepSeek.
  const supportsReasoningEffort = isAutoModelId(selectedModelId)
    || selectedModel?.provider === 'deepseek';
  const reasoningEffort = supportsReasoningEffort ? selectedReasoningEffort : undefined;

  // ── Hooks ──
  const {
    messages: cloudMessages, fullTree, sendMessage, status, error,
    isLoading: cloudIsLoading, isStopped, handleStop: handleCloudStop,
    sessionIdRef, data, switchBranch, currentLeafId, setMessages: setCloudMessages,
    clearConversation: clearCloudConversation
  } = useChatSession({
    sessionId, initialMessages, token, selectedModelId, reasoningEffort, permissionMode, transport: host.transport,
    isSearchMode, isKnowledgeMode, onStreamFinished, spaceId,
    incognito: incognito && !sessionId,
  });

  useEffect(() => {
    if (!sessionId) return;
    // The draft stamp is on the session row now; the next new chat
    // starts from the default again.
    setDraftMemoryOff(false);
    setDraftRepository(null);
    if (incognito) {
      // Navigating to a saved chat closes the incognito one for good:
      // drop its messages so they cannot resurface in a later draft.
      setIncognito(false);
      setCloudMessages([]);
    }
  }, [sessionId, incognito, setCloudMessages]);

  // Local environment (Desktop only): the local conversation is this
  // conversation — same message flow, composer routes by environment.
  // Local runs bind the conversation's workspace: the draft/explicit
  // selection first, then the server binding's local root, then the
  // host's first workspace (the panel-era default).
  const boundWorkspaceId = bindingInit?.sessionId === sessionId
    && bindingInit.binding && 'workspaceId' in bindingInit.binding
    ? bindingInit.binding.workspaceId
    : undefined;
  const boundWorkspacePath = boundWorkspaceId
    ? workspaceSnapshots.find(
        (snapshot) => snapshot.workspaceId === boundWorkspaceId,
      )?.roots.find((root) => root.role === 'primary')?.path
    : undefined;
  // Entry 7: switching the primary folder mid-session overrides the
  // bound path for this session immediately (binding row updated
  // server-side too); the next local turn reloads instructions,
  // rules, permissions, skills and MCP from the new root.
  const [workspaceOverride, setWorkspaceOverride] = useState<{
    sessionId: string; path: string;
  } | null>(null);
  // docs/specs/session-reliability.md: an existing session never guesses the first registered
  // folder; its attribution comes from the binding, the list row,
  // or the stored local history. Only a draft defaults.
  const localWorkspacePath = (workspaceOverride?.sessionId === sessionId
    ? workspaceOverride.path : undefined)
    ?? selectedWorkspacePath ?? boundWorkspacePath
    ?? (conversation?.workspacePath || undefined)
    ?? (sessionId ? undefined : workspacePaths[0]);
  const local = useLocalSession({
    bridge: localBridge,
    sessionId,
    spaceId,
    permissionMode,
    selectedModelId,
    // Same effort pick as the cloud request; the local host applies
    // it on DeepSeek turns and ignores it otherwise.
    reasoningEffort,
    workspacePath: localWorkspacePath,
    client: host.transport.api,
    serverEnvironment: conversation?.executionEnvironment,
    onRunSettled: (id) => { void onStreamFinished(id); },
    hostOnline: workspaceHost?.health === 'online',
  });
  // Draft creation stamps the current permission mode and (Desktop
  // only) the chosen environment onto the new session row (#2/#3).
  const createSessionForWorkspace = useCallback(
    (path?: string) =>
      createSession(
        path,
        path === selectedWorkspacePath ? selectedWorkspaceSnapshot : undefined,
        {
          permissionMode,
          ...(localBridge
            ? { executionEnvironment: local.draftEnvironment }
            : {}),
          ...(draftMemoryOff ? { memoryEnabled: false } : {}),
          // Only a cloud draft binds its repository; a local draft or
          // an incognito chat (no session row) never carries it.
          ...(draftRepository && !incognito
            && (!localBridge || local.draftEnvironment === 'cloud')
            ? {
                repositoryId: draftRepository.repositoryId,
                ...(draftRepository.branch
                  ? { bindingBranch: draftRepository.branch }
                  : {}),
              }
            : {}),
        },
      ),
    [createSession, selectedWorkspacePath, selectedWorkspaceSnapshot,
      permissionMode, localBridge, local.draftEnvironment, draftMemoryOff,
      draftRepository, incognito],
  );
  // Source gate (docs/specs/session-reliability.md §6): the binding
  // read is a server session read; a local-only or unclassified
  // session never issues it.
  const cloudSessionReads = conversation?.source === 'server'
    || (local.environmentKnown
      && conversation?.source !== 'local'
      && !(local.isLocal && !conversation));
  useEffect(() => {
    setBindingInit(null);
    if (!sessionId || !cloudSessionReads) return;
    let active = true;
    void host.transport.api.get<unknown>(sessionPath(sessionId))
      .then((payload) => {
        if (!active) return;
        const init = parseSessionBindingInit(payload);
        setBindingInit({ sessionId, binding: init.binding });
      })
      .catch(() => {
        // Binding stays unknown-but-enabled; a bind attempt surfaces errors.
        if (active) setBindingInit({ sessionId, binding: null });
      });
    return () => { active = false; };
  }, [sessionId, host, cloudSessionReads]);
  const effectiveLocalWorkspacePath = localWorkspacePath
    ?? local.historyWorkspacePath ?? undefined;
  const messages = local.isLocal ? local.messages : cloudMessages;

  // Checkpoint rewind (#5): local sessions only. The entry points are
  // the user-message action and the diff-card revert button; both open
  // the same confirm dialog listing restore/remove/conflicts first.
  const [rewindTarget, setRewindTarget] = useState<LocalRewindTarget | null>(null);
  const [rewindPreview, setRewindPreview] = useState<LocalRewindPreview | null>(null);
  const [rewindBusy, setRewindBusy] = useState(false);
  const [rewindError, setRewindError] = useState<string | null>(null);
  const [rewindMode, setRewindMode] = useState<LocalRewindMode>('both');
  const rewindAvailable = local.isLocal && Boolean(effectiveLocalWorkspacePath)
    && !local.running;
  const openRewind = useCallback((target: LocalRewindTarget) => {
    setRewindMode('both');
    setRewindTarget(target);
    setRewindPreview(null);
    setRewindError(null);
    void local.previewRewind(target)
      .then(setRewindPreview)
      .catch((error: unknown) => setRewindError(
        error instanceof Error ? error.message : String(error)));
    // local.previewRewind is stable per session/workspace.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [local.previewRewind]);
  const confirmRewind = useCallback(async () => {
    if (!rewindTarget || rewindBusy) return;
    setRewindBusy(true);
    setRewindError(null);
    try {
      const target = 'turnIndex' in rewindTarget
        ? { ...rewindTarget, mode: rewindMode }
        : rewindTarget;
      const result = await local.applyRewind(target);
      setRewindTarget(null);
      setRewindPreview(null);
      // Honest counts: zero restored is never reported as success.
      globalToast(result.counts.restored > 0
        || result.conversationTruncated
        ? t('chat.rewind.done_counts', { ...result.counts })
        : t('chat.rewind.done_nothing', { ...result.counts }));
    } catch (error) {
      setRewindError(error instanceof Error ? error.message : String(error));
    } finally {
      setRewindBusy(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [local.applyRewind, rewindBusy, rewindMode, rewindTarget, t]);
  // CLI-synced sessions are a read-only mirror (#1): gate in UI instead
  // of letting the Gateway 400 surface as an English error.
  const cliSyncReadOnly = Boolean(sessionId && conversation?.cliSync?.enabled);
  // Desktop-local session opened on Web (#3): read-only note, composer
  // disabled; the Gateway also hard-gates chat for the local mark.
  const localReadOnly = Boolean(
    sessionId && !localBridge
      && conversation?.executionEnvironment === 'local',
  );
  const composerReadOnly = cliSyncReadOnly || localReadOnly;
  const [forkPending, setForkPending] = useState(false);
  const [permissionNextTurn, setPermissionNextTurn] = useState(false);
  const forkAndContinue = useCallback(async () => {
    if (!sessionId || forkPending) return;
    setForkPending(true);
    try {
      const result = await host.transport.api.post<any>(
        `/api/sessions/${encodeURIComponent(sessionId)}/fork`, {},
      );
      const forkId = result?.data?.id;
      if (!result?.success || !forkId) throw new Error('fork failed');
      await onStreamFinished(forkId);
      navigate(`/chat/${forkId}`);
    } catch {
      globalToast(t('chat.cli_sync_fork_failed'));
    } finally {
      setForkPending(false);
    }
  }, [sessionId, forkPending, host, onStreamFinished, navigate, t]);
  const isLoading = cloudIsLoading || local.running;
  useEffect(() => { if (!isLoading) setPermissionNextTurn(false); }, [isLoading]);
  const handleStop = useCallback(() => {
    if (local.isLocal) local.cancel();
    else handleCloudStop();
  }, [handleCloudStop, local]);

  // Cloud @ file mentions: the bound repository's files, same menu
  // shape as local bound folders. Draft picks read the repository
  // directly; a started session reads through its binding. No
  // binding (or a failed list) simply offers no file entries —
  // search, knowledge and skills still show.
  const [cloudFileMentions, setCloudFileMentions] =
    useState<MentionFileOption[]>([]);
  const [cloudFileMentionsTruncated, setCloudFileMentionsTruncated] =
    useState(false);
  const cloudMentionKey = local.isLocal || (sessionId && !cloudSessionReads)
    ? ''
    : sessionId ?? (draftRepository
      ? `draft:${draftRepository.repositoryId}@${draftRepository.branch ?? ''}`
      : '');
  useEffect(() => {
    if (!cloudMentionKey) {
      setCloudFileMentions([]);
      setCloudFileMentionsTruncated(false);
      return;
    }
    let live = true;
    const base = sessionId
      ? `/api/code/sessions/${encodeURIComponent(sessionId)}`
      : `/api/code/repositories/${encodeURIComponent(draftRepository!.repositoryId)}`;
    const branchQuery = !sessionId && draftRepository?.branch
      ? `&branch=${encodeURIComponent(draftRepository.branch)}` : '';
    let truncated = false;
    const walk = async (
      dir: string, depth: number, out: MentionFileOption[],
    ): Promise<void> => {
      if (out.length >= 500) { truncated = true; return; }
      if (depth > 3) { truncated = true; return; }
      const payload = await host.transport.api.get<any>(
        `${base}/files?path=${encodeURIComponent(dir)}${branchQuery}`)
        .catch(() => null);
      const entries = payload?.success ? payload.data?.entries : null;
      if (!Array.isArray(entries)) return;
      for (const entry of entries) {
        if (out.length >= 500) { truncated = true; return; }
        if (entry.kind === 'directory') {
          if (!entry.name.startsWith('.')
              && entry.name !== 'node_modules') {
            await walk(entry.path, depth + 1, out);
          }
        } else {
          out.push({
            id: `repo:${entry.path}`,
            label: entry.name,
            desc: entry.path,
          });
        }
      }
    };
    void (async () => {
      const out: MentionFileOption[] = [];
      await walk('', 0, out);
      if (live) {
        setCloudFileMentions(out);
        setCloudFileMentionsTruncated(truncated);
      }
    })();
    return () => { live = false; };
    // cloudMentionKey captures session/repository/branch changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cloudMentionKey]);
  // Read one bound-repository file for an @ reference at send time.
  // Binary, truncated or over-cap files refuse visibly instead of
  // riding the message partial or silent.
  const resolveCloudReference = useCallback(async (
    repositoryPath: string,
  ) => {
    const base = sessionId
      ? `/api/code/sessions/${encodeURIComponent(sessionId)}`
      : draftRepository
        ? `/api/code/repositories/${encodeURIComponent(draftRepository.repositoryId)}`
        : null;
    if (!base) throw new Error(t('chat.local.panes.cloud_files_unavailable'));
    const branchQuery = !sessionId && draftRepository?.branch
      ? `&branch=${encodeURIComponent(draftRepository.branch)}` : '';
    const payload = await host.transport.api.get<any>(
      `${base}/file?path=${encodeURIComponent(repositoryPath)}${branchQuery}`);
    const data = payload?.success ? payload.data : null;
    if (!data) {
      const error = payload?.error;
      throw new Error(typeof error === 'string' ? error
        : error?.message ?? t('chat.local.panes.cloud_files_unavailable'));
    }
    const name = repositoryPath.split('/').pop() ?? repositoryPath;
    if (typeof data.sizeBytes === 'number'
        && data.sizeBytes > 25 * 1024 * 1024) {
      throw new Error(t('chat.reference_too_large', { path: repositoryPath }));
    }
    if (data.dataUrl && data.mediaType) {
      const binary = atob(String(data.dataUrl).split(',')[1] ?? '');
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) {
        bytes[i] = binary.charCodeAt(i);
      }
      return {
        name, contentType: data.mediaType as string,
        file: new File([bytes], name, { type: data.mediaType }),
      };
    }
    if (data.binary) {
      throw new Error(t('chat.reference_binary', { path: repositoryPath }));
    }
    if (data.truncated) {
      throw new Error(t('chat.reference_truncated', { path: repositoryPath }));
    }
    const extension = name.split('.').pop()?.toLowerCase() ?? '';
    const contentType = extension === 'md' ? 'text/markdown'
      : extension === 'json' ? 'application/json'
      : 'text/plain';
    return {
      name, contentType,
      file: new File([String(data.content ?? '')], name,
        { type: contentType }),
    };
  }, [draftRepository, host, sessionId, t]);

  const speech = useMessageSpeech(host.transport.fetch, JSON.stringify([sessionId, currentLeafId, spaceId, user?.id]),
    () => globalToast(t('chat.read_aloud_failed', 'Read aloud failed.')));
  const tokenUsage = useSessionUsage(sessionId, selectedModelId, currentLeafId, token, isLoading, host.transport.api, cloudSessionReads);
  // Changes entries: diff cards recorded in the conversation (the
  // cloud source) merged with live local tool cards by tool call id.
  // Every count — activity panel, workspace badges, pane header —
  // derives from this one list with the pane's aggregation口径.
  const changesEntries = useMemo(() => mergeChangesEntries(
    diffCardEntriesFromMessages(messages),
    local.runState.tools
      .filter((tool) => tool.card)
      .map((tool) => ({
        id: tool.toolCallId,
        card: tool.card!,
        checkpointId: tool.checkpointId,
      })),
  ), [messages, local.runState.tools]);
  const sessionChangesTotals = useMemo(
    () => computeChangesTotals(changesEntries), [changesEntries]);
  const listLocalFiles = localBridge?.listLocalFiles;
  const searchLocalFiles = localBridge?.searchLocalFiles;
  const cancelLocalFileSearch = localBridge?.cancelLocalFileSearch;
  const readLocalFile = localBridge?.readLocalFile;
  const writeLocalFile = localBridge?.writeLocalFile;
  const localFileLoader = useMemo<FilePaneLoader | undefined>(() =>
    listLocalFiles && readLocalFile && effectiveLocalWorkspacePath
      ? {
          list: (path) => listLocalFiles(effectiveLocalWorkspacePath, path),
          search: ({ signal, ...request }) => {
            if (!searchLocalFiles) {
              return Promise.reject(new Error(
                t('chat.files.tree_filter_failed', {
                  message: 'search unavailable',
                })));
            }
            const id = `files-search-${Math.random().toString(36).slice(2)}`;
            const onAbort = () => {
              void cancelLocalFileSearch?.(id).catch(() => undefined);
            };
            if (signal.aborted) onAbort();
            else signal.addEventListener('abort', onAbort, { once: true });
            return searchLocalFiles({
              id, workspace: effectiveLocalWorkspacePath, ...request,
            }).finally(() => signal.removeEventListener('abort', onAbort));
          },
          read: (path) => readLocalFile(effectiveLocalWorkspacePath, path),
          write: writeLocalFile
            ? (request) => writeLocalFile({
                workspace: effectiveLocalWorkspacePath, permissionMode, ...request,
              })
            : undefined,
        }
      : undefined,
  [listLocalFiles, searchLocalFiles, cancelLocalFileSearch, readLocalFile, writeLocalFile, effectiveLocalWorkspacePath, permissionMode, t]);
  const cloudFilesBound = !local.isLocal && sessionId
    && bindingInit?.sessionId === sessionId
    && bindingInit.binding
    && bindingInit.binding.environment === 'cloud'
    && !('stale' in bindingInit.binding);
  const [fileOpenRequest, setFileOpenRequest] = useState<{
    path: string; nonce: number;
  } | null>(null);
  const fileOpenNonceRef = useRef(0);
  // One tab layer: FilePane reports open files, WorkspaceTabs renders
  // them as workspace tabs, clicks come back as tab commands.
  const [fileTabSummaries, setFileTabSummaries] = useState<
    FileTabSummary[]>([]);
  const [activeFileTabId, setActiveFileTabId] = useState<string | null>(
    null);
  const [fileTabCommand, setFileTabCommand] = useState<{
    type: 'activate' | 'close' | 'reorder';
    path: string;
    targetPath?: string;
    nonce: number;
  } | null>(null);
  const fileTabCommandNonceRef = useRef(0);
  const sendFileTabCommand = useCallback((
    type: 'activate' | 'close' | 'reorder',
    path: string,
    targetPath?: string,
  ) => {
    fileTabCommandNonceRef.current += 1;
    setFileTabCommand({
      type, path, targetPath, nonce: fileTabCommandNonceRef.current,
    });
  }, []);
  const handleFileTabsChange = useCallback((
    tabs: FileTabSummary[], activeId: string | null,
  ) => {
    setFileTabSummaries((prev) => (
      JSON.stringify(prev) === JSON.stringify(tabs) ? prev : tabs));
    setActiveFileTabId(activeId);
  }, []);
  // Live git changes (Working tree / branch): local host or cloud
  // endpoint, same snapshot shape. Polls while bound — throttled
  // while a turn runs, paused while the document is hidden; a
  // sequence guard drops stale results, failures keep last data.
  const [gitSnapshots, setGitSnapshots] = useState<{
    workingTree: GitChangesSnapshot | null;
    branch: GitChangesSnapshot | null;
  }>({ workingTree: null, branch: null });
  const [gitLoading, setGitLoading] = useState(false);
  const [gitError, setGitError] = useState<string | null>(null);
  const gitSeqRef = useRef(0);
  const gitInFlightRef = useRef(false);
  const gitBoundKey = local.isLocal
    ? effectiveLocalWorkspacePath
      ? `local:${effectiveLocalWorkspacePath}` : null
    : cloudFilesBound
      ? `cloud-session:${sessionId}`
      : draftRepository
        ? `cloud-draft:${draftRepository.repositoryId}@${draftRepository.branch ?? ''}`
        : null;
  const refreshGitChanges = useCallback(async () => {
    if (!gitBoundKey || gitInFlightRef.current) return;
    gitInFlightRef.current = true;
    const seq = ++gitSeqRef.current;
    setGitLoading(true);
    const fetchScope = async (
      scope: 'working-tree' | 'branch',
    ): Promise<GitChangesSnapshot> => {
      if (local.isLocal) {
        if (!localBridge?.getLocalGitChanges
          || !effectiveLocalWorkspacePath) {
          throw new Error(t('chat.changes.reload_unavailable'));
        }
        return localBridge.getLocalGitChanges(
          effectiveLocalWorkspacePath, scope);
      }
      const base = cloudFilesBound
        ? `/api/code/sessions/${encodeURIComponent(sessionId!)}`
        : `/api/code/repositories/${encodeURIComponent(draftRepository!.repositoryId)}`;
      const branchQuery = !cloudFilesBound && draftRepository?.branch
        ? `&branch=${encodeURIComponent(draftRepository.branch)}` : '';
      const payload = await host.transport.api.get<any>(
        `${base}/changes?scope=${scope}${branchQuery}`);
      if (!payload?.success || !payload.data) {
        const error = payload?.error;
        throw new Error(typeof error === 'string' ? error
          : error?.message ?? t('chat.changes.load_failed',
            { message: scope }));
      }
      const parsed = gitChangesSnapshotSchema.safeParse(payload.data);
      if (!parsed.success) {
        throw new Error(t('chat.changes.load_failed',
          { message: scope }));
      }
      return parsed.data;
    };
    try {
      const [wt, br] = await Promise.allSettled([
        fetchScope('working-tree'), fetchScope('branch'),
      ]);
      if (gitSeqRef.current !== seq) return;
      // One scope failing keeps the other's fresh data.
      setGitSnapshots((prev) => ({
        workingTree: wt.status === 'fulfilled'
          ? wt.value : prev.workingTree,
        branch: br.status === 'fulfilled' ? br.value : prev.branch,
      }));
      const failed = [wt, br].find(
        (r): r is PromiseRejectedResult => r.status === 'rejected');
      setGitError(failed
        ? (failed.reason instanceof Error
          ? failed.reason.message : String(failed.reason))
        : null);
    } finally {
      gitInFlightRef.current = false;
      if (gitSeqRef.current === seq) setGitLoading(false);
    }
  }, [gitBoundKey, local.isLocal, localBridge, effectiveLocalWorkspacePath,
    cloudFilesBound, sessionId, draftRepository, host, t]);
  const gitBoundKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (gitBoundKeyRef.current !== gitBoundKey) {
      gitBoundKeyRef.current = gitBoundKey;
      gitSeqRef.current += 1;
      setGitSnapshots({ workingTree: null, branch: null });
      setGitError(null);
    }
    if (!gitBoundKey) return;
    void refreshGitChanges();
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') {
        void refreshGitChanges();
      }
    }, isLoading ? 15_000 : 5_000);
    return () => clearInterval(timer);
  }, [gitBoundKey, isLoading, refreshGitChanges]);
  // Counts follow the default scope: Working tree, else Branch
  // (cloud shared checkout), else session records.
  const changesTotals = gitSnapshotTotals(gitSnapshots.workingTree)
    ?? gitSnapshotTotals(gitSnapshots.branch)
    ?? sessionChangesTotals;
  const changesCount = changesTotals.count;
  const revertGitFile = useCallback(async (file: GitChangesFileEntry) => {
    if (!local.isLocal || !localBridge?.revertLocalGitChange
      || !effectiveLocalWorkspacePath) {
      throw new Error(t('chat.changes.revert_unavailable_cloud'));
    }
    if (file.group === 'branch' || file.group === 'conflicted') {
      throw new Error(t('chat.changes.revert_unavailable_conflict'));
    }
    await localBridge.revertLocalGitChange({
      workspace: effectiveLocalWorkspacePath,
      path: file.path,
      previousPath: file.previousPath,
      group: file.group,
      permissionMode,
      confirmed: true,
    });
    await refreshGitChanges();
  }, [local.isLocal, localBridge, effectiveLocalWorkspacePath,
    permissionMode, refreshGitChanges, t]);

  // Per-file session changes for the Files "show changes" toggle —
  // the same aggregation the Changes tab renders.
  const fileChanges = useMemo(
    () => aggregateChangesFiles(changesEntries, 'all'),
    [changesEntries],
  );
  const referenceLinesToComposer = useCallback((reference: string) => {
    setLocalInput((prev: string) => (prev
      ? `${prev.replace(/\s+$/, '')} ${reference} `
      : `${reference} `));
    textAreaRef.current?.focus();
  }, []);
  // One PTY per chat session, owned by the terminal store so tab
  // and session switches keep the shell (and its scrollback) alive;
  // a draft's shell follows it into the created session.
  const terminalSessionKey = sessionId
    ?? `draft:${effectiveLocalWorkspacePath ?? ''}`;
  const previousTerminalKeyRef = useRef(terminalSessionKey);
  useEffect(() => {
    const previous = previousTerminalKeyRef.current;
    if (previous !== terminalSessionKey) {
      if (previous.startsWith('draft:')) {
        terminalSessions.renameKey(previous, terminalSessionKey);
      }
      previousTerminalKeyRef.current = terminalSessionKey;
    }
  }, [terminalSessionKey, sessionId]);
  const renderWorkspaceTab = (tab: WorkspaceTab) => {
    switch (tab.kind) {
      case 'changes':
        return (
          <ChangesPane
            entries={changesEntries}
            workingTree={gitSnapshots.workingTree}
            branchChanges={gitSnapshots.branch}
            gitLoading={gitLoading}
            gitError={gitError}
            onRefreshGit={gitBoundKey
              ? () => void refreshGitChanges() : undefined}
            onRevertGitFile={local.isLocal ? revertGitFile : undefined}
            revertUnavailableReason={local.isLocal
              ? undefined : t('chat.changes.revert_unavailable_cloud')}
            commentScopeKey={gitBoundKey ?? `unbound:${sessionId ?? 'draft'}`}
            workspacePath={local.isLocal ? effectiveLocalWorkspacePath : undefined}
            onOpenExternal={local.isLocal
              && localBridge?.openLocalFileExternal
              && effectiveLocalWorkspacePath
              ? (path) => localBridge.openLocalFileExternal!(
                  effectiveLocalWorkspacePath, path)
              : undefined}
            rewindAvailable={rewindAvailable}
            onRewind={(checkpointId) => openRewind({ checkpointId })}
            onOpenFile={(path) => {
              fileOpenNonceRef.current += 1;
              setFileOpenRequest({ path, nonce: fileOpenNonceRef.current });
              openWorkspaceTabKind('files');
            }}
            onSendComment={(text) => {
              setLocalInput((prev: string) => prev ? `${prev}\n${text}` : text);
              textAreaRef.current?.focus();
            }}
            t={t}
          />
        );
      case 'files': {
        // Attachment/skill preview is a file tab inside FilePane,
        // never a whole-pane replacement: opening or closing it keeps
        // the tree, open file tabs, drafts and scroll intact.
        const saveSkill = (content: string) => saveSkillContent(
          (path, body) => host.transport.api.post(path, body),
          content,
        );
        const attachmentProps = {
          attachment: previewAttachment,
          onCloseAttachment: () => setPreviewAttachment(null),
          onSaveSkill: saveSkill,
        };
        // One tab layer + show-changes + line references: identical
        // wiring on local and cloud; only local capability (external
        // open / reveal / absolute copy path) differs, and the pane
        // states that difference instead of faking the controls.
        const filePaneProps = {
          embeddedTabs: true,
          onTabsChange: handleFileTabsChange,
          tabCommand: fileTabCommand,
          fileChanges,
          onReferenceLines: referenceLinesToComposer,
        };
        return local.isLocal ? (
          <FilePane loader={localFileLoader}
            loaderKey={effectiveLocalWorkspacePath ?? undefined} surface="local"
            emptyReason="unbound-local"
            permissionMode={permissionMode} openRequest={fileOpenRequest}
            workspacePath={effectiveLocalWorkspacePath ?? undefined}
            externalEditors={externalEditors}
            onOpenEditor={localBridge?.openLocalFileInEditor && effectiveLocalWorkspacePath
              ? (path, editor) => localBridge.openLocalFileInEditor!(effectiveLocalWorkspacePath, path, editor)
              : undefined}
            onOpenExternal={local.isLocal
              && localBridge?.openLocalFileExternal
              && effectiveLocalWorkspacePath
              ? (path) => localBridge.openLocalFileExternal!(
                  effectiveLocalWorkspacePath, path)
              : undefined}
            onRevealInFolder={localBridge?.revealLocalFile
              && effectiveLocalWorkspacePath
              ? (path) => localBridge.revealLocalFile!(
                  effectiveLocalWorkspacePath, path)
              : undefined}
            {...filePaneProps}
            {...attachmentProps} t={t} />
        ) : cloudFilesBound ? (
          <CloudFilePane sessionId={sessionId!}
            apiGet={host.transport.api.get} t={t}
            openRequest={fileOpenRequest}
            {...filePaneProps}
            {...attachmentProps}
            onAskModify={(path) => {
              setLocalInput(t('chat.cloud.ask_modify_prompt', { path }));
              textAreaRef.current?.focus();
            }} />
        ) : draftRepository ? (
          // Draft pick, session not created yet: the picked
          // repository (and branch) reads read-only, same pane.
          <CloudFilePane repositoryId={draftRepository.repositoryId}
            branch={draftRepository.branch}
            apiGet={host.transport.api.get} t={t}
            openRequest={fileOpenRequest}
            {...filePaneProps}
            {...attachmentProps}
            onAskModify={(path) => {
              setLocalInput(t('chat.cloud.ask_modify_prompt', { path }));
              textAreaRef.current?.focus();
            }} />
        ) : (
          <FilePane loader={undefined} surface="cloud"
            emptyReason="unbound-cloud" {...filePaneProps}
            {...attachmentProps} t={t} />
        );
      }
      case 'terminal':
        return (
          <TerminalPane bridge={localBridge}
            workspacePath={local.isLocal ? effectiveLocalWorkspacePath : undefined}
            sessionKey={terminalSessionKey} t={t} />
        );
      case 'side-chat': {
        const chat = sideChats.find((entry) => entry.id === tab.sideChatId);
        if (!chat) return null;
        return (
          <SideChatPane
            key={chat.id}
            chat={chat}
            onChatChange={(patch) => setSideChats((prev) =>
              prev.map((entry) => entry.id === chat.id ? patch(entry) : entry))}
            parentSessionId={sessionId}
            onCreateSession={createSideChatSession}
            onClearChat={() => clearSideChat(chat)}
            onRetryLoad={() => void loadSideChatMessages(chat)}
            onDirectoriesChange={async (directories) => {
              if (!localBridge?.updateLocalSideChatDirectories
                  || !sessionId) {
                throw new Error(t('chat.side_chat.unavailable'));
              }
              await localBridge.updateLocalSideChatDirectories(
                chat.id, sessionId, directories);
            }}
            isLocal={local.isLocal}
            bridge={localBridge}
            workspacePath={local.isLocal ? effectiveLocalWorkspacePath : undefined}
            permissionMode={reviewMode ?? permissionMode}
            onPermissionModeChange={handleComposerPermissionModeChange}
            selectedModelId={selectedModelId}
            models={models}
            onModelChange={setSelectedModelId}
            reasoningEffort={reasoningEffort}
            onReasoningEffortChange={supportsReasoningEffort ? setReasoningEffort : undefined}
            token={token}
            transport={host.transport}
            search={isSearchMode}
            knowledge={isKnowledgeMode}
            localSkills={local.isLocal ? localSkills : undefined}
            skillsError={local.isLocal ? localSkillsError : undefined}
            fileMentions={local.isLocal ? localFileMentions : cloudFileMentions}
            resolveCloudReference={local.isLocal
              ? undefined : resolveCloudReference}
            onPreviewAttachment={handlePreviewAttachment}
            fileMentionsTruncated={local.isLocal
              ? localFileMentionsTruncated
              : cloudFileMentionsTruncated}
            localSandbox={local.isLocal ? local.sandboxStatus : undefined}
            onMainTabChange={onMainTabChange}
            onOpenProject={onOpenProject}
            readOnly={composerReadOnly}
            t={t}
          />
        );
      }
      case 'browser':
        return (
          <BrowserPane bridge={localBridge}
            workspacePath={local.isLocal ? effectiveLocalWorkspacePath : undefined}
            isLocal={local.isLocal}
            permissionMode={permissionMode}
            changesCount={changesCount}
            onOpenConfigFile={local.isLocal && effectiveLocalWorkspacePath
              && localBridge?.writeLocalFile
              ? ({ confirmed, template, editor }) => {
                  const openConfig = () => {
                    if (editor && localBridge.openLocalFileInEditor) {
                      void localBridge.openLocalFileInEditor(effectiveLocalWorkspacePath,
                        '.ocean/launch.json', editor).catch((error: unknown) => {
                        globalToast(error instanceof Error ? error.message : String(error));
                      });
                      return;
                    }
                    fileOpenNonceRef.current += 1;
                    setFileOpenRequest({
                      path: '.ocean/launch.json',
                      nonce: fileOpenNonceRef.current,
                    });
                    openWorkspaceTabKind('files');
                  };
                  // Create-only write: an existing launch.json is
                  // opened as-is, never clobbered by the template.
                  void localBridge.writeLocalFile!({
                    workspace: effectiveLocalWorkspacePath,
                    path: '.ocean/launch.json',
                    content: template,
                    permissionMode,
                    confirmed,
                    create: true,
                  }).then(openConfig, (error: unknown) => {
                    const message = error instanceof Error
                      ? error.message : String(error);
                    if (/exist/i.test(message)) openConfig();
                    else globalToast(message);
                  });
                }
              : undefined}
            onScreenshot={(dataUrl) => {
              try {
                const binary = atob(dataUrl.split(',')[1]);
                const bytes = Uint8Array.from(binary, char => char.charCodeAt(0));
                addFiles([new File([bytes], `browser-${Date.now()}.png`, { type: 'image/png' })]);
              } catch { globalToast(t('chat.browser_tab.failed', { message: 'Invalid screenshot' })); }
            }}
            onPickElement={(html) => {
              setLocalInput((prev: string) => prev
                ? `${prev}\n${html}` : html);
              textAreaRef.current?.focus();
            }}
            t={t} />
        );
      case 'ios-simulator':
        return <SimulatorPane bridge={localBridge} t={t} />;
      default:
        return null;
    }
  };
  // ── 标准 UI message data parts 中的 Artifact 去重渲染 ──
  const artifacts = useMemo(() => {
    if (!data || !Array.isArray(data)) return [];
    const seen = new Set<string>();
    const list: any[] = [];
    for (const d of data as any[]) {
      const artifact = d?.type === 'data-artifact' ? d.data : undefined;
      if (artifact?.artifactId) {
        const key = `${artifact.runId}:${artifact.artifactId}`;
        if (!seen.has(key)) {
          seen.add(key);
          list.push(artifact);
        }
      }
    }
    return list;
  }, [data]);

  // Memory write-back notices (issue 5): automatic saves/forgets are
  // visible in the chat, not only in the settings management tab.
  const memoryNotices = useMemo(() => {
    if (!data || !Array.isArray(data)) return [];
    const seen = new Set<string>();
    const list: any[] = [];
    for (const d of data as any[]) {
      const notice = d?.type === 'data-memory' ? d.data : undefined;
      if (notice?.action === 'saved' || notice?.action === 'forgotten') {
        const key = `${notice.runId}:${notice.toolCallId}`;
        if (!seen.has(key)) { seen.add(key); list.push(notice); }
      }
    }
    return list;
  }, [data]);

  // Overwrite-style generative-UI context (ui/update-model-context):
  // latest value wins, attached to the next outgoing message.
  const pendingUiContextRef = useRef<string | null>(null);
  const consumePendingUiContext = useCallback(() => {
    const value = pendingUiContextRef.current;
    pendingUiContextRef.current = null;
    return value;
  }, []);
  const seenMentionFilesRef = useRef<Set<string>>(new Set());
  // Conversation scope shared by the send queue and draft
  // persistence: draft scope migrates into the session it becomes.
  const [queueScope, setQueueScope] = useState(
    () => sessionId ?? 'draft');
  const [queueMigrateFrom, setQueueMigrateFrom] =
    useState<string | null>(null);
  const queueScopeSessionRef = useRef(sessionId);
  const queueScopeRef = useRef(queueScope);
  queueScopeRef.current = queueScope;
  useEffect(() => {
    const previous = queueScopeSessionRef.current;
    queueScopeSessionRef.current = sessionId;
    if (shouldResetSessionScopedState(previous, sessionId)) {
      setQueueMigrateFrom(null);
      setQueueScope(sessionId ?? `draft-${Date.now()}`);
    } else if (!previous && sessionId) {
      // Draft became this session: same conversation, queue
      // migrates under the session scope.
      setQueueMigrateFrom(queueScopeRef.current);
      migratePersistedDraft(queueScopeRef.current, sessionId);
      setQueueScope(sessionId);
    }
  }, [sessionId]);
  const {
    localInput, setLocalInput, selectedSkill, setSelectedSkill, attachments,
    addFiles, retryFile, addReference, removeReference, clearAttachments,
    restoreAttachments, takeSnapshot,
    firstSendPhase, takePendingFirstSend, completePendingFirstSend,
    abandonPendingFirstSend, clearFirstSendDraft,
    removeFile,
    textAreaRef, onFormSubmit, ghostText, setGhostText, isPredicting
  } = useChatInput({
    sendMessage, createSession: createSessionForWorkspace, onSessionCreated: (id: string) => {
      bindDraftMode(id);
      if (draftWorkspacePath) {
        setDraftBoundWorkspace({ sessionId: id, path: draftWorkspacePath });
      }
      local.bindEnvironment(id);
    }, workspacePath: selectedWorkspacePath, token, selectedModelId, reasoningEffort,
    isSearchMode, isKnowledgeMode, navigate,
    sessionIdRef, setIsLocalThinking, userScrolledUpRef, isLoading, client: host.transport.api, consumePendingUiContext,
    incognito: incognito && !sessionId && !local.isLocal,
    draftScope: incognito && !sessionId ? null : queueScope,
    localAttachments: local.isLocal,
    resolveCloudReference: local.isLocal ? undefined : resolveCloudReference,
    onNotice: (reason) => globalToast(t(
      reason === 'uploading'
        ? 'chat.attachment_uploading_notice'
        : 'chat.attachment_failed_notice')),
    onRestoreAttachments: (restored) => {
      for (const item of restored) {
        if (item.referencePath) {
          seenMentionFilesRef.current.delete(item.referencePath);
        }
      }
    },
  });
  // Switching away before the first-send auto-submit runs
  // abandons the in-memory send (§7); the persisted backup
  // under the created session loads again on return.
  useEffect(() => {
    if (sessionId) abandonPendingFirstSend(sessionId);
  }, [sessionId, abandonPendingFirstSend]);
  // Explore example prompts arrive as a pending prompt: prefill
  // the composer of the new-session draft, never auto-send.
  useEffect(() => {
    // Only a new-session draft (or the session the prompt was
    // queued for) consumes it; other drafts are never overwritten.
    const apply = (text: string | null) => {
      if (!text) return;
      // Never replace an existing draft: append the example below it.
      setLocalInput((current: string) => current.trim()
        ? `${current}\n${text}` : text);
    };
    apply(consumePendingPrompt(sessionId));
    const onPending = () => {
      apply(consumePendingPrompt(sessionId));
    };
    window.addEventListener(PENDING_PROMPT_EVENT, onPending);
    return () => window.removeEventListener(PENDING_PROMPT_EVENT, onPending);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId]);
  // Entry 7 @ file mentions: list workspace files (primary root 0,
  // additional roots 1..n) through the bridge, depth/size capped.
  const [localFileMentions, setLocalFileMentions] = useState<
    Array<{ id: string; label: string; desc?: string }>>([]);
  const [localFileMentionsTruncated, setLocalFileMentionsTruncated] =
    useState(false);
  const mentionRootsKey = local.isLocal
    ? [effectiveLocalWorkspacePath ?? '', ...local.additionalDirectories].join('\n')
    : '';
  useEffect(() => {
    if (!local.isLocal || !localBridge?.listLocalFiles
        || !effectiveLocalWorkspacePath) {
      setLocalFileMentions([]);
      setLocalFileMentionsTruncated(false);
      return;
    }
    let live = true;
    let truncated = false;
    const roots = [effectiveLocalWorkspacePath, ...local.additionalDirectories];
    const walk = async (
      root: string, rootIndex: number, dir: string, depth: number,
      out: Array<{ id: string; label: string; desc?: string }>,
    ): Promise<void> => {
      if (out.length >= 500 || depth > 3) { truncated = true; return; }
      const listing = await localBridge.listLocalFiles!(root, dir)
        .catch(() => null);
      if (!listing) return;
      for (const entry of listing.entries) {
        if (out.length >= 500) { truncated = true; return; }
        const rel = dir ? `${dir}/${entry.name}` : entry.name;
        if (entry.kind === 'directory') {
          if (!entry.name.startsWith('.')
              && entry.name !== 'node_modules') {
            await walk(root, rootIndex, rel, depth + 1, out);
          }
        } else {
          out.push({
            id: `${rootIndex}:${rel}`,
            label: entry.name,
            desc: rootIndex === 0 ? rel : `${roots[rootIndex]} · ${rel}`,
          });
        }
      }
    };
    void (async () => {
      const out: Array<{ id: string; label: string; desc?: string }> = [];
      for (const [index, root] of roots.entries()) {
        await walk(root, index, '', 0, out);
      }
      if (live) {
        setLocalFileMentions(out);
        setLocalFileMentionsTruncated(truncated);
      }
    })();
    return () => { live = false; };
    // mentionRootsKey captures root changes; bridge identity is unstable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mentionRootsKey]);
  // Local skills menu/slash/@ source: host discovery for the bound
  // workspace (+ additional folders), refreshed when roots change.
  const [localSkills, setLocalSkills] = useState<
    Array<{ name: string; description: string; source?: string }>>([]);
  const [localSkillsError, setLocalSkillsError] = useState<string | undefined>();
  useEffect(() => {
    if (!local.isLocal || !localBridge?.listLocalSkills) {
      setLocalSkills([]);
      setLocalSkillsError(undefined);
      return;
    }
    let live = true;
    void localBridge.listLocalSkills(
      effectiveLocalWorkspacePath, local.additionalDirectories)
      .then((skills) => {
        if (live && Array.isArray(skills)) {
          setLocalSkills(skills.filter(skill =>
            skill && typeof skill.name === 'string'
            && typeof skill.description === 'string'));
          setLocalSkillsError(undefined);
        }
      })
      .catch((error) => {
        if (!live) return;
        setLocalSkills([]);
        setLocalSkillsError(error instanceof Error ? error.message : String(error));
      });
    return () => { live = false; };
    // mentionRootsKey captures root changes; bridge identity is unstable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mentionRootsKey, local.isLocal]);
  /** Restore cards a failed/queued send consumed: their mention
   *  nodes are not in the restored text, so the editor must not
   *  delete them on the next keystroke. */
  const restoreDraftAttachments = useCallback((
    restored: Parameters<typeof restoreAttachments>[0],
  ) => {
    for (const item of restored) {
      if (item.referencePath) {
        seenMentionFilesRef.current.delete(item.referencePath);
      }
    }
    restoreAttachments(restored);
  }, [restoreAttachments]);
  const handleMentionFilesChange = useCallback((
    referencePaths: string[],
  ) => {
    // Only a mention the editor previously reported deletes its
    // card by disappearing; a card restored after a failed send
    // (mention node gone from the restored text) is kept.
    const { removed, nextSeen } = mentionReferenceSync(
      seenMentionFilesRef.current, referencePaths);
    seenMentionFilesRef.current = nextSeen;
    for (const referencePath of removed) {
      removeReference(referencePath);
    }
    for (const referencePath of referencePaths) {
      if (!attachments.some(
        (attachment) => attachment.referencePath === referencePath)) {
        const mention = (local.isLocal
          ? localFileMentions : cloudFileMentions).find(
          (entry) => entry.id === referencePath);
        addReference(
          referencePath,
          mention?.label ?? referencePath.split('/').pop() ?? referencePath,
          'application/octet-stream');
      }
    }
  }, [addReference, attachments, cloudFileMentions, local.isLocal, localFileMentions, removeReference]);

  // Entry 7 folder changes: picker -> trust check -> confirm dialog
  // (untrusted folders always confirm; switching the primary always
  // confirms because rules reload and rewind scope resets).
  const [folderChange, setFolderChange] = useState<{
    kind: 'add' | 'switch'; path: string; trusted: boolean;
  } | null>(null);
  const [folderChangeBusy, setFolderChangeBusy] = useState(false);
  const beginFolderChange = useCallback(async (kind: 'add' | 'switch') => {
    if (!sessionId || !localBridge?.pickLocalFolder) return;
    const path = await localBridge.pickLocalFolder().catch(() => null);
    if (!path) return;
    if (kind === 'add'
        && (path === effectiveLocalWorkspacePath
          || local.additionalDirectories.includes(path))) {
      globalToast(t('chat.local.folder_already_added'));
      return;
    }
    if (kind === 'switch' && path === effectiveLocalWorkspacePath) return;
    let trusted = false;
    try {
      trusted = (await localBridge.checkLocalWorkspaceTrust?.(path))
        ?.trusted ?? false;
    } catch {
      globalToast(t('chat.local.folder_unavailable'));
      return;
    }
    if (kind === 'add' && trusted) {
      local.setAdditionalDirectories(
        [...local.additionalDirectories, path]);
      globalToast(t('chat.local.folder_added', { path }));
      return;
    }
    setFolderChange({ kind, path, trusted });
  }, [local, localBridge, effectiveLocalWorkspacePath, sessionId, t]);
  const confirmFolderChange = useCallback(async () => {
    if (!folderChange || !sessionId || folderChangeBusy) return;
    setFolderChangeBusy(true);
    try {
      if (!folderChange.trusted) {
        await localBridge?.checkLocalWorkspaceTrust?.(folderChange.path, true);
      }
      if (folderChange.kind === 'add') {
        local.setAdditionalDirectories(
          [...local.additionalDirectories, folderChange.path]);
        globalToast(t('chat.local.folder_added', { path: folderChange.path }));
      } else {
        // Ensure the workspace record exists, then rebind the session
        // row; the override makes the next turn run in the new root
        // even before the sidebar snapshot refreshes.
        const snapshot = await onWorkspacePathChange?.(folderChange.path);
        if (snapshot?.workspaceId) {
          await host.transport.api.put(
            `/api/sessions/${encodeURIComponent(sessionId)}/workspace-binding`,
            { environment: 'local', workspaceId: snapshot.workspaceId });
        }
        setWorkspaceOverride({ sessionId, path: folderChange.path });
        globalToast(t('chat.local.folder_switched', { path: folderChange.path }));
      }
      setFolderChange(null);
    } catch {
      globalToast(t('chat.local.folder_unavailable'));
    } finally {
      setFolderChangeBusy(false);
    }
  }, [folderChange, folderChangeBusy, host, local, localBridge,
    onWorkspacePathChange, sessionId, t]);

  // Send queue (docs/specs/composer-message-flow.md):
  // submitting while a turn runs queues a draft snapshot behind
  // it — visible above the composer, cancellable, drained in
  // order. Edit/retry resends queue through the same list.
  // The queue belongs to this conversation: switching away
  // retains its entries under its scope (shown again on return)
  // and never drains them into another conversation. The
  // draft-to-first-send transition keeps the same scope.
  const online = useConnectivity();
  const sendQueue = useSendQueue(
    isLoading || firstSendPhase !== null,
    queueScope, queueMigrateFrom, !online);
  const handleSubmitRef = useRef<
    (e?: any, snapshot?: ComposerSnapshot) => Promise<boolean>
  >(async () => false);

  // /clear, one semantics everywhere: clear this conversation's
  // messages, keep the session, its binding and the draft text.
  // While a turn runs it queues behind the turn like a send.
  const executeClear = useCallback(async (): Promise<boolean> => {
    try {
      if (local.isLocal && sessionId) {
        if (!await local.clearConversation()) {
          throw new Error(t('chat.local.unavailable'));
        }
      } else if (sessionId) {
        await host.transport.api.delete(
          `/api/sessions/${encodeURIComponent(sessionId)}/messages`);
        // SDK list, stored tree and leaf reset together: cleared
        // history cannot resurface and the next send is a new root.
        clearCloudConversation();
        void onStreamFinished(sessionId).catch(() => undefined);
      } else {
        clearCloudConversation();
      }
      globalToast(t('chat.slash.cleared'));
      return true;
    } catch (error) {
      globalToast(t('chat.slash.clear_failed', {
        message: error instanceof Error ? error.message : String(error),
      }));
      return false;
    }
  }, [host, local, sessionId, clearCloudConversation, onStreamFinished, t]);
  // Queued work runs through refs: a closure captured while a
  // turn runs would see the stale running state and refuse.
  const executeClearRef = useRef(executeClear);
  executeClearRef.current = executeClear;
  const requestClear = useCallback(() => {
    if (isLoading || firstSendPhase !== null) {
      if (!sendQueue.enqueue(
        '/clear', () => executeClearRef.current(),
        { offlineOk: local.isLocal })) {
        globalToast(t('chat.queue.full'));
      }
      return;
    }
    void executeClear();
  }, [executeClear, isLoading, firstSendPhase, sendQueue, t, local.isLocal]);

  // Composer routing by session environment: local sessions run on the
  // Desktop runtime, cloud sessions on the Gateway. A brand-new local
  // conversation still creates its session record first (identity and
  // sidebar entry), pins the environment to it, then auto-submits here.
  const handleSubmit = useCallback(async (
    e?: any, snapshot?: ComposerSnapshot,
  ): Promise<boolean> => {
    if (e && typeof e.preventDefault === 'function') e.preventDefault();
    // First-send creation in flight (§7): Enter and the send
    // button both land here; duplicates neither create nor
    // send again, edits merge into the first-send snapshot.
    if (!snapshot && firstSendPhase === 'creating') return true;
    if (!snapshot) {
      // A draft that is exactly a system command executes it, in
      // either environment — the literal text never sends.
      // Handwritten commands take the menu path even with
      // attachment cards on the draft; the cards stay as draft.
      const command = parseSystemCommandText(localInput)
        ?? (selectedSkill?.name === 'clear'
          || selectedSkill?.name === 'prompt'
          ? selectedSkill.name : null);
      if (command === 'clear') {
        setLocalInput('');
        if (selectedSkill?.name === 'clear') setSelectedSkill(null);
        requestClear();
        return true;
      }
      if (command === 'prompt') {
        if (selectedSkill?.name === 'prompt') setSelectedSkill(null);
        setLocalInput(t('chat.slash.prompt_template'));
        return true;
      }
      if (isLoading || firstSendPhase === 'pending-send'
          || (!online && !local.isLocal)) {
        const queued = takeSnapshot();
        if (!queued) return false;
        const label = queuedMessageLabel({
          text: queued.text,
          attachmentNames: queued.attachments.map(a => a.name),
        });
        if (!sendQueue.enqueue(
          label,
          () => handleSubmitRef.current(undefined, queued),
          { offlineOk: local.isLocal },
        )) {
          // Queue full: the draft goes back, nothing is eaten.
          setLocalInput((previous) => previous || queued.text);
          restoreDraftAttachments(queued.attachments);
          if (queued.skill) {
            setSelectedSkill((previous) => previous ?? queued.skill);
          }
          globalToast(t('chat.queue.full'));
          return false;
        }
        if (!online && !local.isLocal) {
          globalToast(t('chat.reliability.offline_queued'));
        }
        return true;
      }
    }
    if (local.isLocal && sessionId) {
      const draft: ComposerSnapshot = snapshot ?? {
        text: localInput, attachments, skill: selectedSkill,
        search: isSearchMode, knowledge: isKnowledgeMode,
      };
      // A first-send snapshot refused by validation goes back to
      // the composer (§7), period input winning; releasing the
      // gate in the auto-submit must not eat it.
      const restoreFirstSend = () => {
        if (!snapshot?.restoreOnFailure) return;
        setLocalInput((previous) => previous || draft.text);
        if (draft.attachments.length) {
          restoreDraftAttachments(draft.attachments);
        }
        if (draft.skill) {
          setSelectedSkill((previous) => previous ?? draft.skill);
        }
        setIsLocalThinking(false);
      };
      if (draft.attachments.some(
        (attachment) => attachment.status === 'uploading'
          || (attachment.status === 'ready'
            && !attachment.localDataBase64
            && !attachment.referencePath))) {
        globalToast(t('chat.attachment_uploading_notice'));
        restoreFirstSend();
        return false;
      }
      if (draft.attachments.some(
        (attachment) => attachment.status === 'failed'
          && !(snapshot && attachment.errorReason === 'reference'))) {
        globalToast(t('chat.attachment_failed_notice'));
        restoreFirstSend();
        return false;
      }
      const text = draft.text.trim()
        ? draft.text : t('chat.local.attachments_only_prompt');
      if ((!draft.text.trim() && draft.attachments.length === 0)
          || local.running) {
        restoreFirstSend();
        return false;
      }
      const submittedInput = draft.text;
      const submittedAttachments = draft.attachments;
      if (!snapshot) {
        setLocalInput('');
        clearAttachments();
        setSelectedSkill(null);
      }
      const pendingAttachments = draft.attachments.map((attachment) => ({
        name: attachment.name,
        mediaType: attachment.contentType,
        dataBase64: attachment.localDataBase64,
        referencePath: attachment.referencePath,
        previewUrl: attachment.url,
      }));
      userScrolledUpRef.current = false;
      const pendingContext = snapshot
        ? snapshot.uiContext : consumePendingUiContext();
      const pendingSkill = draft.skill;
      const sent = await local.send(
        pendingContext ? `${text}\n\n${pendingContext}` : text,
        pendingAttachments.length ? pendingAttachments : undefined,
        { skillName: pendingSkill?.name, webSearch: draft.search, knowledge: draft.knowledge, memoryEnabled: localMemoryEnabled });
      // A failed local send eats nothing (docs/specs/session-reliability.md): input, attachments
      // and the skill chip (issue 12) all come back for resend.
      // Anything typed or attached during the run wins / is kept.
      // A queued snapshot instead reports failure to the queue,
      // which keeps the entry visible for retry/cancel.
      // An @ reference abort marks its card failed with the
      // host's reason; the draft (or queued snapshot) keeps it
      // visible for retry/remove instead of resending blind.
      const referenceFailure = !sent
        ? local.referenceFailureRef.current : null;
      const markedAttachments = referenceFailure
        ? submittedAttachments.map((attachment) =>
          attachment.referencePath === referenceFailure.referencePath
            ? { ...attachment, status: 'failed' as const,
                errorReason: 'reference' as const,
                errorMessage: referenceFailure.message }
            : attachment)
        : submittedAttachments;
      if (!sent && snapshot && referenceFailure) {
        snapshot.attachments = markedAttachments;
      }
      if (sent && snapshot?.restoreOnFailure) {
        clearFirstSendDraft(snapshot);
      }
      if (!sent && (!snapshot || snapshot.restoreOnFailure)) {
        setLocalInput((previous) => previous || submittedInput);
        if (markedAttachments.length) {
          restoreDraftAttachments(markedAttachments);
        }
        if (pendingSkill) {
          setSelectedSkill((previous) => previous ?? pendingSkill);
        }
      }
      return sent;
    }
    return onFormSubmit(e, snapshot);
  }, [attachments, clearAttachments, restoreDraftAttachments, local, localInput, onFormSubmit, selectedSkill, isSearchMode, isKnowledgeMode, localMemoryEnabled, sessionId,
    setLocalInput, setSelectedSkill, t, consumePendingUiContext,
    isLoading, firstSendPhase, clearFirstSendDraft,
    requestClear, sendQueue, takeSnapshot, online]);
  handleSubmitRef.current = handleSubmit;

  // Prefill a new conversation from the public homepage without automatically sending it.
  // Only consume the URL hint once, so normal editing and session changes are unaffected.
  const homepagePromptConsumed = useRef(false);
  useEffect(() => {
    if (homepagePromptConsumed.current || sessionId) return;
    const suggestedPrompt = host.consumeHomepagePrompt();
    if (!suggestedPrompt) return;
    homepagePromptConsumed.current = true;
    setLocalInput(suggestedPrompt);
  }, [sessionId, setLocalInput, host]);

  // ── Local UI State ──
  const [previewAttachment, setPreviewAttachment] = useState<{ name: string; contentType: string; url: string } | null>(null);
  const [isModelDropdownOpen, setIsModelDropdownOpen] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const runInteraction = useRunInteractions({ sessionId, leafId: currentLeafId, token, isLoading, data, client: host.transport.api, onStreamFinished, enabled: !local.isLocal && cloudSessionReads });
  const { pendingApproval, pendingInquiry, reviewMode } = runInteraction;
  // One permission-change path for both composers: the side chat
  // composer shows and changes the main session's tier it follows.
  const handleComposerPermissionModeChange = (mode: string, immediate = false) => {
    const next = mode === 'auto' || mode === 'bypass' ? mode : 'manual';
    if (pendingInquiry?.planReview) {
      // Plan review: transient only, never PATCH the session (#2).
      void runInteraction.changeReviewMode(next).catch(error => globalToast(String(error)));
      return;
    }
    selectMode({ scope: modeScope, mode: next });
    if (isLoading && !immediate) setPermissionNextTurn(true);
    if (sessionId) {
      void host.transport.api.patch(
        `/api/sessions/${encodeURIComponent(sessionId)}`,
        { permissionMode: next },
      ).catch(() => {
        selectMode(undefined);
        globalToast(t('chat.permission_mode_save_failed'));
      });
    }
  };
  // Todo driver (A9): cloud sessions read the server-owned projection
  // (Gateway produces the declaration on plan approval / AGP and derives
  // status from RunStep evidence). Desktop-local sessions have no Gateway
  // Run, so they keep the local projection from the approved plan text.
  const serverTodo = useServerTodo({
    sessionId, token, enabled: !local.isLocal && cloudSessionReads,
    active: isLoading || Boolean(pendingInquiry) || Boolean(pendingApproval),
    client: host.transport.api,
  });
  const [todoPlanText, setTodoPlanText] = useState<string | null>(null);
  const [todoConfirmed, setTodoConfirmed] = useState<string[]>([]);
  useEffect(() => { setTodoPlanText(null); setTodoConfirmed([]); }, [sessionId]);
  useEffect(() => {
    if (!local.isLocal) return;
    const text = local.runState.approvals.find(a => a.planReview)?.planReview?.text;
    if (text) setTodoPlanText(text);
  }, [local.isLocal, local.runState.approvals]);
  const localTodoSnapshot = useMemo(
    () => local.isLocal
      ? projectTodo(todoPlanText, messages as never[], isLoading, todoConfirmed)
      : null,
    [local.isLocal, todoPlanText, messages, isLoading, todoConfirmed]);
  const todoSnapshot = local.isLocal ? localTodoSnapshot : serverTodo.snapshot;
  const todoLoggedRef = useRef<string>('');
  useEffect(() => {
    // Local measurement reporting: validated + stored by the Gateway
    // endpoint instead of localStorage. Cloud measurement is reported by
    // useServerTodo and computed server-side.
    if (!local.isLocal || !sessionId || !localTodoSnapshot?.closed) return;
    const key = JSON.stringify(localTodoSnapshot.steps.map(s => s.status));
    if (todoLoggedRef.current === key) return;
    todoLoggedRef.current = key;
    void reportTodoMeasurement(host.transport.api, sessionId,
      localMeasurementRecord(localTodoSnapshot)).catch(() => undefined);
  }, [local.isLocal, sessionId, localTodoSnapshot, host.transport.api]);
  // Plan-review mode is transient: it never writes back into the
  // session selection or the stamped permissionMode (#2).
  const [activeCapsule, setActiveCapsule] = useState<{
    toolCallId?: string;
    uiKit?: any;
    mcpApp?: unknown;
    toolInput?: unknown;
    toolResult?: unknown;
    artifact?: {
      type: 'code' | 'web';
      title: string;
      content: string;
      language?: string;
    }
  } | null>(null);
  const [isRightSidebarOpen, setIsRightSidebarOpen] = useState(false);
  const [workspaceFullscreen, setWorkspaceFullscreen] = useState(false);
  // Width reported by the right column (0 when collapsed / not right-docked):
  // the header draws the divider at this offset so the drag line runs through
  // its own band too.
  const [rightPanelWidth, setRightPanelWidth] = useState(0);
  // Open tabs in the right column. Its default state is the entry list, where
  // there is nothing to enlarge, so the fullscreen control stays hidden.
  const [rightPanelTabCount, setRightPanelTabCount] = useState(0);
  useEffect(() => {
    if (!isRightSidebarOpen || activeCapsule) setWorkspaceFullscreen(false);
  }, [isRightSidebarOpen, activeCapsule]);
  const [activityPanelOpen, setActivityPanelOpen] = useState(false);
  const [workspaceTabRequest, setWorkspaceTabRequest] = useState<{
    kind: WorkspaceTabKind; sideChatId?: string; title?: string;
    nonce: number;
  } | null>(null);
  // Bumped when the conversation changes: remounts the workspace tab
  // column so tabs, pane state and side chats never leak across
  // sessions. The draft-to-first-send transition does not bump it.
  const [workspaceResetNonce, setWorkspaceResetNonce] = useState(0);
  const [workspaceFindRequest, setWorkspaceFindRequest] = useState<{
    nonce: number;
  } | null>(null);
  const workspaceFindNonceRef = useRef(0);
  const [workspaceTabCloseRequest, setWorkspaceTabCloseRequest] =
    useState<{ tabId: string; nonce: number } | null>(null);
  const workspaceTabNonceRef = useRef(0);
  useEffect(() => terminalSessions.onExit(terminalSessionKey, () => {
    workspaceTabNonceRef.current += 1;
    setWorkspaceTabCloseRequest({
      tabId: 'terminal', nonce: workspaceTabNonceRef.current,
    });
    terminalSessions.close(terminalSessionKey);
  }), [terminalSessionKey]);
  const openWorkspaceTabKind = useCallback((kind: WorkspaceTabKind) => {
    workspaceTabNonceRef.current += 1;
    setWorkspaceTabRequest({ kind, nonce: workspaceTabNonceRef.current });
    setIsRightSidebarOpen(true);
  }, []);
  const openSideChatTabInstance = useCallback((chat: SideChat) => {
    workspaceTabNonceRef.current += 1;
    setWorkspaceTabRequest({
      kind: 'side-chat', sideChatId: chat.id, title: chat.title,
      nonce: workspaceTabNonceRef.current,
    });
    setIsRightSidebarOpen(true);
  }, []);
  // Attachment card preview: a reference card opens its file in
  // the Files tab; any other ready card opens the attachment
  // preview tab. No ready card is a dead control.
  const handlePreviewAttachment = useCallback((entry: any) => {
    if (!entry) { setPreviewAttachment(null); return; }
    if (entry.referencePath) {
      const path = String(entry.referencePath)
        .replace(/^repo:/, '').replace(/^\d+:/, '');
      fileOpenNonceRef.current += 1;
      setFileOpenRequest({ path, nonce: fileOpenNonceRef.current });
      openWorkspaceTabKind('files');
      return;
    }
    setPreviewAttachment(entry);
  }, [openWorkspaceTabKind]);
  // Picking an attachment preview opens the Files tab that hosts it.
  useEffect(() => {
    if (previewAttachment) openWorkspaceTabKind('files');
  }, [previewAttachment, openWorkspaceTabKind]);
  // "Move to new window" lands here with ?workspaceTab=<kind>.
  useEffect(() => {
    try {
      const kind = new URLSearchParams(window.location.search)
        .get('workspaceTab');
      if (kind && ['changes', 'browser', 'files', 'terminal',
        'side-chat', 'ios-simulator'].includes(kind)) {
        if (kind === 'side-chat') {
          // Resolved once the persisted list loads (below).
          pendingUrlSideChatRef.current =
            new URLSearchParams(window.location.search).get('sideChatId')
            ?? '';
          setIsRightSidebarOpen(true);
        } else {
          openWorkspaceTabKind(kind as WorkspaceTabKind);
        }
      }
    } catch { /* no window in some hosts */ }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // Side chats (docs/specs/workspace-panels.md): independent persisted sessions
  // owned by this main session, local and cloud under the same
  // rules. State lives here so the activity panel list and the tab
  // instances show the same chats; messages never enter the main
  // session. Empty drafts exist only in state until first send.
  const [sideChats, setSideChats] = useState<SideChat[]>([]);
  const [sideChatsLoading, setSideChatsLoading] = useState(false);
  const [sideChatsError, setSideChatsError] = useState<string | null>(null);
  const pendingUrlSideChatRef = useRef<string | null>(null);
  const sideChatsParentRef = useRef<string | null>(null);

  const loadSideChatMessages = useCallback(async (chat: SideChat) => {
    if (local.isLocal || !chat.sessionId || chat.messagesLoaded) return;
    setSideChats((prev) => prev.map((entry) => entry.id === chat.id
      ? { ...entry, loadError: undefined } : entry));
    try {
      const result = await host.transport.api.get<any>(
        `/api/sessions/${encodeURIComponent(chat.sessionId)}/messages`);
      const messages = sideChatMessagesFromStored(result?.data);
      setSideChats((prev) => prev.map((entry) => entry.id === chat.id
        ? { ...entry, messages, messagesLoaded: true, loadError: undefined }
        : entry));
    } catch (error) {
      setSideChats((prev) => prev.map((entry) => entry.id === chat.id
        ? {
            ...entry,
            loadError: error instanceof Error ? error.message : String(error),
          }
        : entry));
    }
    // local.isLocal/host identity are read at call time.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [host]);

  const openSideChatById = useCallback((id: string) => {
    const chat = sideChats.find((entry) => entry.id === id);
    if (!chat || chat.running) return;
    void loadSideChatMessages(chat);
    openSideChatTabInstance(chat);
  }, [sideChats, loadSideChatMessages, openSideChatTabInstance]);

  const newSideChat = useCallback(() => {
    const draft = findEmptySideChatDraft(sideChats)
      ?? newSideChatDraft(crypto.randomUUID());
    if (!sideChats.some((entry) => entry.id === draft.id)) {
      setSideChats((prev) => [...prev, draft]);
    }
    openSideChatTabInstance(draft);
  }, [sideChats, openSideChatTabInstance]);

  const createSideChatSession = useCallback(async (title: string) => {
    if (!sessionId) throw new Error(t('chat.side_chat.no_parent'));
    const result = await host.transport.api.post<any>(
      `/api/sessions/${encodeURIComponent(sessionId)}/side-chats`,
      { title });
    const id = result?.data?.id;
    if (!result?.success || typeof id !== 'string' || !id) {
      throw new Error('Side chat session creation failed');
    }
    return id;
  }, [host, sessionId, t]);

  const clearSideChat = useCallback(async (chat: SideChat) => {
    if (chat.persisted) {
      if (local.isLocal) {
        if (!localBridge?.clearLocalSideChat || !sessionId) {
          throw new Error(t('chat.side_chat.unavailable'));
        }
        await localBridge.clearLocalSideChat(chat.id, sessionId);
      } else if (chat.sessionId) {
        await host.transport.api.delete(
          `/api/sessions/${encodeURIComponent(chat.sessionId)}/messages`);
      }
    }
    setSideChats((prev) => prev.map((entry) => entry.id === chat.id
      ? { ...entry, title: '', messages: [], messagesLoaded: true }
      : entry));
  }, [host, local.isLocal, localBridge, sessionId, t]);

  const deleteSideChat = useCallback(async (id: string) => {
    const chat = sideChats.find((entry) => entry.id === id);
    if (!chat) return;
    try {
      if (chat.persisted) {
        if (local.isLocal) {
          if (!localBridge?.deleteLocalSideChat || !sessionId) {
            throw new Error(t('chat.side_chat.unavailable'));
          }
          await localBridge.deleteLocalSideChat(chat.id, sessionId);
        } else if (chat.sessionId) {
          await host.transport.api.delete(
            `/api/sessions/${encodeURIComponent(chat.sessionId)}`);
        }
      }
      setSideChats((prev) => prev.filter((entry) => entry.id !== id));
      workspaceTabNonceRef.current += 1;
      setWorkspaceTabCloseRequest({
        tabId: sideChatTabId(id), nonce: workspaceTabNonceRef.current,
      });
    } catch (error) {
      globalToast(t('chat.side_chat.failed', {
        message: error instanceof Error ? error.message : String(error),
      }));
    }
  }, [host, local.isLocal, localBridge, sessionId, sideChats, t]);

  // Restore this main session's side chats on open/refresh. Local
  // reads the host store; cloud reads the session list under the
  // parent. In-memory drafts and already-loaded chats survive a
  // reload of the same parent (environment resolution can re-run it).
  useEffect(() => {
    if (!sessionId) {
      sideChatsParentRef.current = null;
      setSideChats([]);
      setSideChatsError(null);
      return;
    }
    let live = true;
    const previousParent = sideChatsParentRef.current;
    const parentChanged = previousParent !== null
      && previousParent !== sessionId;
    // Source gate (§6): unclassified sessions wait instead of
    // reading server side-chats for a local-only parent.
    if (!local.isLocal && !cloudSessionReads) return;
    sideChatsParentRef.current = sessionId;
    if (parentChanged) setSideChats([]);
    setSideChatsLoading(true);
    setSideChatsError(null);
    const restore = async (): Promise<SideChat[]> => {
      if (local.isLocal) {
        if (!localBridge?.listLocalSideChats) {
          throw new Error(t('chat.side_chat.unavailable'));
        }
        const rows = await localBridge.listLocalSideChats(sessionId);
        return rows.map((row) => ({
          id: row.id,
          sessionId: row.id,
          title: row.title,
          messages: row.messages,
          loadError: row.saveError
            ? t('session.history_save_failed') : undefined,
          additionalDirectories: row.additionalDirectories,
          persisted: true,
          messagesLoaded: true,
        }));
      }
      const result = await host.transport.api.get<any>(
        `/api/sessions/${encodeURIComponent(sessionId)}/side-chats`);
      const rows = Array.isArray(result?.data) ? result.data : [];
      return rows.map((row: any) => ({
        id: row.id,
        sessionId: row.id,
        title: typeof row.title === 'string' ? row.title : '',
        messages: [],
        additionalDirectories: [],
        persisted: true,
        messagesLoaded: false,
      }));
    };
    void restore()
      .then((restored) => {
        if (!live) return;
        setSideChats((prev) => {
          // Drafts survive the main draft becoming a session
          // (previousParent null); switching main sessions drops all.
          const kept = parentChanged ? [] : prev.filter((entry) =>
            !entry.persisted
            || (previousParent === sessionId
              && entry.messagesLoaded && entry.messages.length > 0));
          const keptIds = new Set(kept.map((entry) => entry.id));
          return [
            ...restored.filter((entry) => !keptIds.has(entry.id)),
            ...kept,
          ];
        });
        const pending = pendingUrlSideChatRef.current;
        if (pending !== null) {
          pendingUrlSideChatRef.current = null;
          const target = restored.find((entry) => entry.id === pending);
          if (target) {
            void loadSideChatMessages(target);
            openSideChatTabInstance(target);
          } else {
            const draft = newSideChatDraft(crypto.randomUUID());
            setSideChats((prev) => [...prev, draft]);
            openSideChatTabInstance(draft);
          }
        }
      })
      .catch((error) => {
        if (!live) return;
        setSideChatsError(t('chat.side_chat.load_failed', {
          message: error instanceof Error ? error.message : String(error),
        }));
      })
      .finally(() => { if (live) setSideChatsLoading(false); });
    return () => { live = false; };
    // localBridge identity is unstable across renders.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId, local.isLocal, host, workspaceHost?.health === 'online', cloudSessionReads]);
  // Activity panel data: Gateway MCP connector status and, for local
  // sessions, the host git/gh Create PR chain. Fetched on panel open
  // so the status is current, not a mount-time snapshot.
  const [connectors, setConnectors] = useState<ConnectorStatus[]>([]);
  const [connectorsError, setConnectorsError] = useState(false);
  const [prStatus, setPrStatus] = useState<LocalPrStatus | null>(null);
  const [prBusy, setPrBusy] = useState(false);
  const [prError, setPrError] = useState<string | null>(null);
  const [prResult, setPrResult] = useState<{
    url: string; existing: boolean;
  } | null>(null);
  // Session isolation: side chats, Create PR state and the workspace
  // column belong to one conversation. Switching conversations (or
  // returning to a new-chat draft) resets them; the first send
  // turning a draft into a session keeps what the draft built.
  const sessionIdRefForScope = useRef(sessionId);
  useEffect(() => {
    const previous = sessionIdRefForScope.current;
    sessionIdRefForScope.current = sessionId;
    if (!shouldResetSessionScopedState(previous, sessionId)) return;
    setSideChats([]);
    setSideChatsLoading(false);
    setSideChatsError(null);
    setWorkspaceTabCloseRequest(null);
    setPrStatus(null);
    setPrBusy(false);
    setPrError(null);
    setPrResult(null);
    setConnectors([]);
    setConnectorsError(false);
    setActivityPanelOpen(false);
    setPreviewAttachment(null);
    setFileOpenRequest(null);
    setFileTabSummaries([]);
    setActiveFileTabId(null);
    setFileTabCommand(null);
    setWorkspaceTabRequest(null);
    setWorkspaceResetNonce((nonce) => nonce + 1);
  }, [sessionId]);
  useEffect(() => {
    if (!activityPanelOpen) return;
    let live = true;
    void host.transport.api.get<unknown>('/api/mcp-servers')
      .then((payload) => {
        if (!live) return;
        setConnectors(parseConnectors(payload));
        setConnectorsError(false);
      })
      .catch(() => { if (live) setConnectorsError(true); });
    if (local.isLocal && effectiveLocalWorkspacePath
        && localBridge?.getLocalPrStatus) {
      void localBridge.getLocalPrStatus(effectiveLocalWorkspacePath)
        .then((status) => { if (live) setPrStatus(status); })
        .catch(() => { if (live) setPrStatus(null); });
    } else {
      setPrStatus(null);
    }
    return () => { live = false; };
    // localBridge identity is unstable across renders.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activityPanelOpen, host, local.isLocal, effectiveLocalWorkspacePath, sessionId]);
  const createPrFromPanel = useCallback(async (input: {
    title: string; body: string; draft: boolean;
  }) => {
    if (!localBridge?.createLocalPr || !effectiveLocalWorkspacePath || prBusy) return;
    // A result landing after a session switch belongs to the old
    // conversation and must not surface in the new one.
    const startedInSession = sessionId;
    const stillCurrent = () =>
      sessionIdRefForScope.current === startedInSession;
    setPrBusy(true);
    setPrError(null);
    try {
      const result = await localBridge.createLocalPr({
        workspace: effectiveLocalWorkspacePath,
        title: input.title,
        body: input.body,
        draft: input.draft,
        permissionMode: permissionMode as 'manual' | 'auto' | 'bypass',
        confirmed: permissionMode === 'manual',
      });
      if (stillCurrent()) setPrResult(result);
    } catch (error) {
      if (stillCurrent()) {
        setPrError(t('chat.activity.create_pr_failed', {
          message: error instanceof Error ? error.message : String(error),
        }));
      }
    } finally {
      if (stillCurrent()) setPrBusy(false);
    }
  }, [localBridge, effectiveLocalWorkspacePath, permissionMode, prBusy, sessionId, t]);
  const prevChangesCountRef = useRef(0);
  useEffect(() => {
    const prev = prevChangesCountRef.current;
    prevChangesCountRef.current = changesCount;
    if (changesCount <= prev || prev === 0) return;
    try {
      if (window.localStorage.getItem('ocean.browser.auto-open') === '0') {
        return;
      }
    } catch { /* default on */ }
    openWorkspaceTabKind('browser');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [changesCount]);
  const activitySources = useMemo(
    () => deriveSources(messages, local.runState.tools),
    [messages, local.runState.tools]);
  // Context usage (§8): measured first — Gateway usage, then the
  // local runtime's provider-reported usage — and only then a
  // labeled estimate over the whole messages. No measured and
  // nothing to estimate means no number.
  const localMeasuredUsage = local.isLocal && local.measuredUsage
    && !tokenUsage?.context
    ? {
        context: {
          promptTokens: local.measuredUsage.inputTokens,
          estimatedTokens: local.measuredUsage.inputTokens
            + (local.measuredUsage.outputTokens ?? 0),
          contextWindow: null,
          measured: true,
        },
        totals: {
          inputTokens: 0, outputTokens: 0, cacheReadTokens: 0,
          cacheTrackedInputTokens: 0, unknownCalls: 0, measuredCalls: 0,
        },
      }
    : null;
  const localContextEstimate = local.isLocal && messages.length > 0
    && !tokenUsage?.context && !localMeasuredUsage
    && estimateContextTokens(messages) > 0
    ? {
        context: {
          promptTokens: 0,
          estimatedTokens: estimateContextTokens(messages),
          contextWindow: null,
        },
        totals: {
          inputTokens: 0, outputTokens: 0, cacheReadTokens: 0,
          cacheTrackedInputTokens: 0, unknownCalls: 0, measuredCalls: 0,
        },
      }
    : null;
  const localContextUsage = localMeasuredUsage ?? localContextEstimate;
  // Workspace entry set (docs/specs/workspace-panels.md): a started conversation
  // shows the full list; a draft shows workspace tools only —
  // Changes / Side chat join after the first message, cloud drafts
  // never list Terminal / iOS Simulator, and an unbound draft lists
  // nothing (guidance instead). Bound means a local folder is
  // resolved, or a cloud repository is picked for the draft.
  const started = conversationStarted({
    sessionId,
    messageCount: messages.length,
    submitted: status === 'submitted',
  });
  const workspaceBound = local.isLocal
    ? Boolean(effectiveLocalWorkspacePath) : Boolean(draftRepository);
  // iOS Simulator joins a local draft only on detection: iOS
  // project markers in the folder (root or ios/) or a usable host
  // simulator. Probed when the sidebar opens; the simulator answer
  // is host-level and cached, the project answer is per folder.
  const [iosDetected, setIosDetected] = useState<{
    workspace: string; detected: boolean;
  } | null>(null);
  const simulatorDetectedRef = useRef<boolean | null>(null);
  useEffect(() => {
    if (started || !local.isLocal || !effectiveLocalWorkspacePath
        || !isRightSidebarOpen) return;
    if (iosDetected?.workspace === effectiveLocalWorkspacePath) return;
    let live = true;
    const workspace = effectiveLocalWorkspacePath;
    void (async () => {
      let detected = simulatorDetectedRef.current ?? false;
      let probeFailed = false;
      const probes: Array<Promise<void>> = [];
      if (localBridge?.listLocalFiles) {
        probes.push((async () => {
          try {
            const root = await localBridge.listLocalFiles!(workspace, '');
            const names = root.entries.map((entry) => entry.name);
            if (hasIosProjectMarkers(names)) { detected = true; return; }
            if (root.entries.some((entry) =>
              entry.name === 'ios' && entry.kind === 'directory')) {
              const ios = await localBridge.listLocalFiles!(workspace, 'ios');
              if (hasIosProjectMarkers(
                ios.entries.map((entry) => entry.name))) detected = true;
            }
          } catch { probeFailed = true; }
        })());
      }
      if (simulatorDetectedRef.current === null
          && localBridge?.getLocalSimulator) {
        probes.push((async () => {
          try {
            const info = await localBridge.getLocalSimulator!();
            simulatorDetectedRef.current = info.available;
            if (info.available) detected = true;
          } catch {
            // Not cached: a transient host failure retries on the
            // next sidebar open instead of hiding the entry for good.
            probeFailed = true;
          }
        })());
      }
      await Promise.all(probes);
      // A failed probe with no positive detection is not an answer:
      // leave the entry hidden now, retry on the next open.
      if (live && (detected || !probeFailed)) {
        setIosDetected({ workspace, detected });
      }
    })();
    return () => { live = false; };
    // localBridge identity is unstable across renders; the probe
    // keys are the draft state, folder and sidebar visibility.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [started, local.isLocal, effectiveLocalWorkspacePath, isRightSidebarOpen,
    iosDetected?.workspace]);
  const availableKinds = useMemo(() => workspaceEntryKinds({
    started,
    environment: local.isLocal ? 'local' : 'cloud',
    bound: workspaceBound,
    iosDetected: iosDetectionApplies(iosDetected, effectiveLocalWorkspacePath),
  }), [started, local.isLocal, workspaceBound, iosDetected,
    effectiveLocalWorkspacePath]);
  // Workspace/activity shortcuts (docs/specs/workspace-panels.md) bind
  // identically on Desktop and Web, so the labels in the entry list
  // and "+" menu are true on both surfaces. Gates: the activity
  // panel only once started (and never in incognito), a tab only
  // while its kind is in the entry set — draft ⇧⌘D / ⌘; and
  // cloud-draft ⌘J are not intercepted.
  const activityAvailable = activityPanelAvailable({
    sessionId,
    messageCount: messages.length,
    submitted: status === 'submitted',
  }) && !(incognito && !sessionId) && !activeCapsule;
  useEffect(() => {
    const onWorkspaceKey = (event: KeyboardEvent) => {
      const action = matchWorkspaceShortcut(event);
      if (!action) return;
      if (!workspaceShortcutAllowed(action, {
        activityAvailable, availableKinds,
      })) return;
      event.preventDefault();
      if (action.type === 'activity-panel') {
        setActivityPanelOpen((open) => !open);
      } else if (action.kind === 'side-chat') {
        newSideChat();
      } else {
        openWorkspaceTabKind(action.kind);
      }
    };
    window.addEventListener('keydown', onWorkspaceKey);
    return () => window.removeEventListener('keydown', onWorkspaceKey);
  }, [activityAvailable, availableKinds, localBridge,
    openWorkspaceTabKind, newSideChat]);

  // ── Branching Metadata Calculation ──
  const branchMetadata = useMemo(() => getBranchMetadata(messages, fullTree), [messages, fullTree]);
  const onBranchChange = useCallback((msgId: string, index: number) => {
    const current = fullTree.find(m => m.id === msgId);
    if (!current) return;
    const target = getSiblings(fullTree, current.parentId)[index];
    if (target) switchBranch(target.id);
  }, [fullTree, switchBranch]);

  // ── Effects ──
  useEffect(() => {
    const autoSubmit = Boolean((navigation.state as any)?.autoSubmit);
    const autoSubmitKey = sessionId && autoSubmit ? `${sessionId}:${navigation.key ?? navigation.pathname}` : null;
    if (sessionId && autoSubmitKey && handledAutoSubmitKeyRef.current !== autoSubmitKey) {
      handledAutoSubmitKeyRef.current = autoSubmitKey;
      navigation.clearState?.();
      // Send the consumed first-send snapshot (§7), not whatever
      // the composer holds now; completion releases the queue.
      const pending = takePendingFirstSend(sessionId);
      window.setTimeout(() => {
        void (async () => {
          try {
            await handleSubmit(undefined, pending ?? undefined);
          } finally {
            if (pending) completePendingFirstSend();
          }
        })();
      }, 0);
    }
  }, [sessionId, navigation, handleSubmit,
    takePendingFirstSend, completePendingFirstSend]);

  useEffect(() => {
    if (messages.length > 0 && messages[messages.length - 1].role === 'assistant') {
      setIsLocalThinking(false);
    }
  }, [messages]);

  // ── Scroll Management ──
  const handleScroll = () => {
    if (scrollRef.current) {
      const { scrollTop, scrollHeight, clientHeight } = scrollRef.current;
      const isNearBottom = scrollHeight - scrollTop - clientHeight < 100;
      userScrolledUpRef.current = !isNearBottom;
    }
  };

  useEffect(() => {
    const onFindKey = (event: KeyboardEvent) => {
      if (event.isComposing) return;
      if ((event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'f') {
        // Focus inside the workspace column: ⌘F is the tab find the
        // tab context menu labels, not the conversation find.
        if (document.activeElement instanceof HTMLElement
            && document.activeElement.closest('[data-workspace-tabs]')) {
          event.preventDefault();
          workspaceFindNonceRef.current += 1;
          setWorkspaceFindRequest({
            nonce: workspaceFindNonceRef.current,
          });
          return;
        }
        if (!messages.length) return;
        event.preventDefault();
        if (!findOpen && document.activeElement instanceof HTMLElement) {
          previousFindFocusRef.current = document.activeElement;
        }
        setFindOpen(true);
        setFindFocusRequest(request => request + 1);
      } else if (findOpen && event.key === 'Escape') {
        event.preventDefault();
        closeFind();
      }
    };
    window.addEventListener('keydown', onFindKey);
    return () => window.removeEventListener('keydown', onFindKey);
  }, [messages.length, findOpen, closeFind]);

  useEffect(() => {
    setFindOpen(false);
  }, [sessionId]);

  const prevMessagesLengthRef = useRef(0);
  // A switch starts at the newest message, never where the previous
  // conversation was left.
  useEffect(() => {
    userScrolledUpRef.current = false;
    prevMessagesLengthRef.current = 0;
  }, [sessionId]);
  useEffect(() => {
    if (findOpen || !scrollRef.current || userScrolledUpRef.current) return;
    // Only an appended message follows smoothly. A session switch, the
    // history hydration that replaces the skeleton and the per-token growth
    // while streaming all land instantly: animating from the top of a
    // refilled column reads as a flash of old-to-new content.
    const appended = prevMessagesLengthRef.current > 0
      && messages.length > prevMessagesLengthRef.current;
    scrollRef.current.scrollTo({
      top: scrollRef.current.scrollHeight,
      behavior: appended ? 'smooth' : 'instant',
    });
    prevMessagesLengthRef.current = messages.length;
  }, [messages, isLoading, findOpen]);

  useEffect(() => {
    if (textAreaRef.current) textAreaRef.current.focus();
  }, [textAreaRef]);

  // ── Actions ──
  // Local resends queued behind a running turn must run the
  // latest local.send, not the closure captured while running
  // (its stale running flag would refuse the queued resend).
  const localResendRef = useRef<
    ((text: string, skillName?: string) => Promise<boolean>) | undefined
  >(undefined);
  localResendRef.current = local.isLocal
    ? (text, skillName) => local.send(text, undefined, { skillName, webSearch: isSearchMode, knowledge: isKnowledgeMode, memoryEnabled: localMemoryEnabled })
    : undefined;
  const stableLocalSend = useCallback(
    (text: string, skillName?: string) =>
      localResendRef.current?.(text, skillName)
        ?? Promise.resolve(false),
    []);
  const { copiedId, copyToClipboard, messageFeedback, setMessageFeedback, editingMessageId, editText, setEditText, editError, startEditing, cancelEdit, submitEdit, handleRegenerate, handleRetry } = useMessageActions({
    host, messages, fullTree, sendMessage, isLoading,
    enqueueResend: (label, run) => {
      const queued = sendQueue.enqueue(label, run);
      if (!queued) globalToast(t('chat.queue.full'));
      return queued;
    },
    // Issue 12: local regenerate/retry/edit resend on the Desktop
    // runtime carrying the original skillName (same form as cloud).
    localSend: local.isLocal ? stableLocalSend : undefined,
  });

  const onExtractArtifact = useCallback((artifact: any) => {
    setActiveCapsule({ artifact: { ...artifact, type: 'code' } });
  }, []);


  const handleDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    if (!composerReadOnly) setIsDragging(true);
  }, [composerReadOnly]);
  const handleDragLeave = useCallback(() => { setIsDragging(false); }, []);
  const handleDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    if (composerReadOnly) return;
    if (e.dataTransfer.files) {
      addFiles(Array.from(e.dataTransfer.files));
    }
  }, [addFiles, composerReadOnly]);

  const lastMessage = messages[messages.length - 1];
  const lastToolInvocations = lastMessage?.parts?.filter((part: any) =>
    part.type === 'tool-invocation' ||
    part.type === 'dynamic-tool' ||
    part.type?.startsWith('tool-')
  ) || lastMessage?.toolInvocations || [];
  const activeInquiryPart = lastMessage?.role === 'assistant'
    ? lastToolInvocations.find((p: any) => {
      const result = p.output ?? p.result;
      return result?.ui?.uiType === 'inquiry_card';
    })
    : null;

  // The workspace tab bar expands on toggle click only; the legacy
  // aside hover preview is deleted with the old column.
  const showHeader = Boolean(sessionId || messages.length > 0 || status === 'submitted');
  // Ghost entry (Anthropic shape): new chats outside a project only;
  // inside a project there is no ghost and memory is turned off from
  // the "+" menu before the first message instead. Local sessions
  // persist on disk, so incognito stays a cloud-only mode.
  const incognitoActive = incognito && !sessionId;
  // Chat-scoped header slots (ghost, notifications, activity) belong to the
  // conversation column, whose right edge *is* the divider once the right
  // column is open: their offsets follow that edge instead of drifting under
  // the panel. Only the collapse toggle belongs to the window itself. The
  // collapsed floor keeps them clear of the toggle while the column is shut.
  const headerSlotRight = (collapsed: number, besidePanel: number) =>
    Math.max(collapsed, rightPanelWidth + besidePanel);
  const incognitoViewRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!incognitoActive || !incognitoViewRef.current) return;
    const view = incognitoViewRef.current;
    const previousFocus = document.activeElement as HTMLElement | null;
    // The workspace remains mounted underneath the temporary view.
    const siblings = Array.from(document.body.children)
      .filter((element): element is HTMLElement => element instanceof HTMLElement && element !== view);
    const previousInert = siblings.map(element => element.inert);
    siblings.forEach(element => { element.inert = true; });
    view.querySelector<HTMLElement>('[data-incognito-close]')?.focus();
    return () => {
      siblings.forEach((element, index) => { element.inert = previousInert[index]; });
      if (previousFocus?.isConnected) previousFocus.focus();
    };
  }, [incognitoActive]);
  // Environment options (deviation 2): Desktop shows a resident
  // single selector in the bottom context bar, Web keeps the "+"
  // menu entry; the option list shape is shared. Desktop lists cloud
  // + this machine (greyed when the local host is not running); Web
  // lists cloud + the user's registered hosts by machine name
  // (greyed when offline), or cloud
  // alone with a connect-Desktop hint when no host is registered.
  // Local execution itself still starts from Desktop — the host RPC
  // surface has no local-chat method — so Web host options are listed
  // with that reason instead of pretending to be selectable.
  const [registeredHosts, setRegisteredHosts] = useState<
    Array<{ hostId: string; name: string; online: boolean }> | null
  >(null);
  useEffect(() => {
    if (localBridge || sessionId) return;
    let active = true;
    void host.transport.api.get<unknown>('/api/workspace-hosts')
      .then((payload) => {
        if (!active) return;
        const data = (payload as { data?: unknown })?.data;
        setRegisteredHosts(Array.isArray(data)
          ? data.filter((entry): entry is { hostId: string; name: string; online: boolean } =>
              Boolean(entry) && typeof entry === 'object'
              && typeof (entry as { name?: unknown }).name === 'string')
            .map((entry) => ({
              hostId: String(entry.hostId ?? entry.name),
              name: entry.name,
              online: entry.online === true,
            }))
          : []);
      })
      .catch(() => { if (active) setRegisteredHosts([]); });
    return () => { active = false; };
  }, [localBridge, sessionId, host]);
  const environmentOptions: EnvironmentOption[] = localBridge
    ? [
        { environment: 'cloud' },
        {
          environment: 'local',
          hostName: workspaceHost?.name,
          online: workspaceHost
            ? !['signed-out', 'unavailable', 'unauthorized']
              .includes(workspaceHost.health)
            : undefined,
        },
      ]
    : [
        { environment: 'cloud' },
        ...(registeredHosts ?? []).map((registered) => ({
          environment: 'local' as const,
          hostName: registered.name,
          online: registered.online,
          disabled: true,
        })),
      ];
  const environmentConnectHint = !localBridge
    && registeredHosts !== null && registeredHosts.length === 0;
  const ghostVisible = !sessionId && (!activeProject || incognitoActive)
    && !local.isLocal && !composerReadOnly;
  // ── Attention state & system touch (notification-reliability §1) ──
  // This surface publishes running / pending-approval / unread for
  // its session; the sidebar dots and the system badge subscribe.
  // Side-chat turns belong to the main session.
  const pendingApprovalCount = (pendingApproval ? 1 : 0)
    + (pendingInquiry ? 1 : 0)
    + local.runState.approvals.length;
  const attentionRunning = isLoading
    || sideChats.some((chat) => chat.running);
  const attentionPrevRef = useRef(new Map<string, {
    running: boolean; pending: number;
  }>());
  useEffect(() => {
    if (!sessionId || (incognito && !sessionId)) return;
    const previous = attentionPrevRef.current.get(sessionId)
      ?? (() => {
        const stored = attentionStore.getSession(sessionId);
        return stored
          ? { running: stored.running, pending: stored.pendingApprovals }
          : { running: false, pending: 0 };
      })();
    const looking = !document.hidden && document.hasFocus();
    const notifyWorthy = shouldNotify({
      documentHidden: document.hidden,
      windowFocused: document.hasFocus(),
      viewingSession: true,
    });
    let unread = attentionStore.getSession(sessionId)?.unread ?? false;
    if (previous.running && !attentionRunning) {
      const failed = Boolean(error)
        || local.runState.status === 'error' || isStopped;
      if (!failed && notifyWorthy) {
        unread = true;
        attentionStore.notify({
          kind: 'turn-completed',
          sessionId,
          title: conversation?.title ?? '',
        });
      }
    }
    if (pendingApprovalCount > previous.pending && notifyWorthy) {
      attentionStore.notify({
        kind: 'approval-pending',
        sessionId,
        title: conversation?.title ?? '',
      });
    }
    if (looking) unread = false;
    attentionPrevRef.current.set(sessionId, {
      running: attentionRunning, pending: pendingApprovalCount,
    });
    attentionStore.publish({
      sessionId,
      running: attentionRunning,
      pendingApprovals: pendingApprovalCount,
      unread,
    });
  }, [sessionId, incognito, attentionRunning, pendingApprovalCount,
    error, isStopped, local.runState.status, conversation?.title]);
  // Returning focus to this session clears its unread mark; merely
  // focusing the window on another session does not (that surface
  // publishes for its own session only).
  useEffect(() => {
    if (!sessionId) return;
    const clearWhenLooking = () => {
      if (!document.hidden && document.hasFocus()) {
        attentionStore.markRead(sessionId);
      }
    };
    clearWhenLooking();
    window.addEventListener('focus', clearWhenLooking);
    document.addEventListener('visibilitychange', clearWhenLooking);
    return () => {
      window.removeEventListener('focus', clearWhenLooking);
      document.removeEventListener('visibilitychange', clearWhenLooking);
    };
  }, [sessionId]);

  // ── Stream-drop recovery (notification-reliability §2) ──
  // A cloud stream that dies on the network is never resent: the
  // persisted turn is recovered by re-reading history with bounded
  // backoff. Recovery is proven by a new assistant tail, not by
  // the refresh merely succeeding.
  const [reconnecting, setReconnecting] = useState(false);
  const [recoveredError, setRecoveredError] = useState<Error | null>(null);
  const messagesRef = useRef(messages);
  messagesRef.current = messages;
  useEffect(() => {
    if (!error || local.isLocal || !sessionId || error === recoveredError) {
      setReconnecting(false);
      return;
    }
    if (!classifyNetworkError(error, online)) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const baselineCount = messagesRef.current.length;
    const recovered = () => {
      const current = messagesRef.current;
      return current.length > baselineCount
        && current[current.length - 1]?.role === 'assistant';
    };
    const attempt = (index: number) => {
      const delay = reconnectDelay(index);
      if (delay === null || cancelled) {
        if (!cancelled && recovered()) setRecoveredError(error);
        setReconnecting(false);
        return;
      }
      setReconnecting(true);
      timer = setTimeout(() => {
        if (cancelled) return;
        // The refresh lands through a parent re-render, so proof
        // is checked at the next attempt, not in the same tick.
        if (recovered()) {
          setRecoveredError(error);
          setReconnecting(false);
          return;
        }
        void onStreamFinished(sessionId)
          .catch(() => undefined)
          .then(() => { if (!cancelled) attempt(index + 1); });
      }, delay);
    };
    attempt(0);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [error, local.isLocal, sessionId, online, onStreamFinished,
    recoveredError]);
  // Network failures present localized; server business errors
  // keep their own wording (notification-reliability §2).
  const displayError = useMemo(() => {
    if (!error || error === recoveredError || reconnecting) return null;
    const kind = classifyNetworkError(error, online);
    if (!kind) return error;
    return new Error(t(`chat.reliability.error_${kind}`));
  }, [error, recoveredError, reconnecting, online, t]);

  const historyBanners: Array<{
    key: string; text: string; retry?: () => void;
    tone?: 'error' | 'warning'; spinning?: boolean;
  }> = [
    ...(!online && !local.isLocal ? [{
      key: 'offline',
      text: t('chat.reliability.offline_banner'),
      tone: 'warning' as const,
    }] : []),
    ...(reconnecting ? [{
      key: 'reconnecting',
      text: t('chat.reliability.reconnecting'),
      tone: 'warning' as const,
      spinning: true,
    }] : []),
    ...(local.isLocal && local.historyError ? [{
      key: 'local-history',
      text: t('session.history_load_failed'),
      retry: local.retryHistory,
    }] : []),
    ...(local.isLocal && local.historySaveError ? [{
      key: 'local-save',
      text: t('session.history_save_failed'),
      retry: () => { void local.retryHistorySave(); },
    }] : []),
    ...(!local.isLocal && conversation?.source !== 'local' && historyError
      ? [{
          key: 'cloud-history',
          text: t('session.cloud_history_load_failed'),
          retry: onRetryHistory,
        }]
      : []),
  ];
  // A conversation that already exists never falls back to the new-chat
  // welcome surface while its history is on the way: the local read goes
  // through the CLI bridge, and the first cloud frame after a switch can land
  // before the messages do. Either way the hero flashing in and out (and the
  // composer recentring) reads as a failed switch.
  const awaitingHistory = Boolean(sessionId) && messages.length === 0
    && historyBanners.length === 0
    && (isLoadingHistory || (local.isLocal && local.historyReading));
  // No placeholder while the history is on its way: a skeleton that appears
  // and vanishes on every switch reads as a flicker, and a read that never
  // reports back would leave it on screen for good. The column is blank until
  // the messages land, which is both quieter and impossible to get stuck.
  const historyLoading = isLoadingHistory || awaitingHistory;
  const isEmptyConversation = !historyLoading && messages.length === 0
    && historyBanners.length === 0;
  const lastVisibleMessageId = messages.at(-1)?.id;
  const visibleMessages = useMemo(() => {
    const unique = new Map(messages.map((message, index) => [message.id || (message as { createdAt?: string | Date }).createdAt || index, message]));
    return Array.from(unique.values()).filter(message => message.role === 'user' || message.role === 'assistant');
  }, [messages]);
  const shareLeafId = !isLoading && !isLoadingHistory && initialMessages.some(message => message.id === lastVisibleMessageId)
    ? lastVisibleMessageId : undefined;
  const sessionView = (
    <motion.div
      key="chat-session-view"
      initial={incognitoActive && !reducedMotion ? { opacity: 0 } : false}
      animate={incognitoActive ? { opacity: 1 } : undefined}
      exit={incognitoActive ? {
        opacity: 0,
        transition: { duration: reducedMotion ? 0 : 0.12, ease: 'easeOut' },
      } : undefined}
      transition={{ duration: reducedMotion ? 0 : incognitoActive ? 0.16 : 0, ease: 'easeOut' }}
      ref={incognitoActive ? incognitoViewRef : undefined}
      data-incognito-theme={incognitoActive ? '' : undefined}
      className={cn("flex-1 flex overflow-hidden h-full relative",
        // No top inset on the row itself: each column owns its own band, so
        // the right column's top row sits in the same window band as the
        // conversation header instead of below it.
        incognitoActive && "fixed inset-0 z-[250] bg-incognito-chrome text-incognito-foreground")}
      onDragOver={handleDragOver}
    >
      {incognitoActive && (
        <div aria-hidden="true" className="titlebar-drag absolute inset-x-0 top-0 h-14"
          style={{ WebkitAppRegion: 'drag' } as React.CSSProperties} />
      )}
      {incognitoActive && (
        <div className={cn(UI_LAYER.navigation,
          "pointer-events-none absolute inset-x-0 top-0 flex h-14 items-center justify-center gap-2 text-sm text-incognito-foreground")}>
          <Ghost aria-hidden="true" className="size-4 text-incognito-muted" />
          <span>{t('chat.incognito_title')}</span>
        </div>
      )}
      {/* Fixed header slots: they sit inside the column band, and the
          conversation header lives inside that column now, so they must stack
          above the header layer to stay visible (same as the collapse toggle). */}
      {ghostVisible && !activeCapsule && (
        <div style={{ right: headerSlotRight(120, 80) }} className={cn("z-[220] absolute titlebar-no-drag", (showHeader || alignSidebarToggleWithHeader) ? "top-0 flex h-14 items-center border-b border-transparent" : "top-[4px]")}>
          <Tooltip disableHoverableContent>
            <TooltipTrigger asChild>
              <HeaderIconButton
                data-incognito-ghost
                data-incognito-close={incognitoActive ? '' : undefined}
                aria-pressed={incognitoActive}
                aria-label={t(incognitoActive ? 'chat.incognito_exit' : 'chat.incognito_enter')}
                disabled={isLoading}
                onClick={() => {
                  if (!incognitoActive) {
                    setIncognito(true);
                    return;
                  }
                  // Exiting never converts the conversation: it is
                  // discarded and cannot be reopened.
                  setIncognito(false);
                  setCloudMessages([]);
                  setDraftMemoryOff(false);
                }}
                style={{ WebkitAppRegion: 'no-drag' } as any}
                className={incognitoActive
                  ? 'bg-muted text-foreground'
                  : 'text-muted-foreground'}
              >
                {incognitoActive ? <CloseIcon size={16} /> : <Ghost size={16} />}
              </HeaderIconButton>
            </TooltipTrigger>
            <TooltipContent variant="inverse" side="bottom">
              {t(incognitoActive ? 'chat.incognito_exit' : 'chat.incognito_desc')}
            </TooltipContent>
          </Tooltip>
        </div>
      )}
      {/* Notification center: fixed slot left of the activity entry;
          account-scoped, and like the activity entry it only exists once the
          conversation has started (a new-chat draft keeps the band quiet).
          Hidden in incognito and capsule surfaces. */}
      {(showHeader && user?.id && !incognitoActive && !activeCapsule) && (
        <div style={{ right: headerSlotRight(84, 44) }} className={cn("z-[220] absolute titlebar-no-drag", (showHeader || alignSidebarToggleWithHeader) ? "top-0 flex h-14 items-center border-b border-transparent" : "top-[4px]")}>
          <NotificationCenter scopeKey={String(user.id)} />
        </div>
      )}
      {/* Activity panel entry: fixed slot left of the sidebar toggle;
          the popover anchors below this icon. */}
      {/* Draft state hides the entry entirely (§5.1): it appears
          after the first message is sent. */}
      {(showHeader && !incognitoActive && !activeCapsule) && (
        <div style={{ right: headerSlotRight(48, 8) }} className={cn("z-[220] absolute titlebar-no-drag", (showHeader || alignSidebarToggleWithHeader) ? "top-0 flex h-14 items-center border-b border-transparent" : "top-[4px]")}>
          <ActivityPanel
            open={activityPanelOpen}
            onOpenChange={setActivityPanelOpen}
            environmentLabel={local.isLocal
              ? workspaceHost?.name ?? t('chat.local.environment.local')
              : t('chat.local.environment.cloud')}
            workspacePath={local.isLocal ? effectiveLocalWorkspacePath : undefined}
            branch={local.isLocal ? local.branchPillLabel : undefined}
            modelLabel={local.isLocal && local.runState.model
              ? `${local.runState.model.id} · ${t(`chat.local.price_tier.${local.runState.priceTier ?? 'offPeak'}`)}${local.runState.permissionMode ? ` · ${local.runState.permissionMode}` : ''}`
              : undefined}
            connectors={connectors}
            connectorsError={connectorsError}
            onReconnectConnector={(id) => {
              void host.transport.api.post(
                `/api/mcp/servers/${encodeURIComponent(id)}/reconnect`, {})
                .then(() => host.transport.api.get<unknown>(
                  '/api/mcp-servers'))
                .then((payload) => setConnectors(parseConnectors(payload)))
                .catch(() => setConnectorsError(true));
            }}
            changesCount={changesCount}
            changesAdditions={changesTotals.additions}
            changesDeletions={changesTotals.deletions}
            onOpenSource={(name) => {
              fileOpenNonceRef.current += 1;
              setFileOpenRequest({
                path: name, nonce: fileOpenNonceRef.current,
              });
              openWorkspaceTabKind('files');
            }}
            onAddSourceFiles={addFiles}
            prStatus={prStatus}
            prUnavailableReason={!local.isLocal
              ? t('chat.activity.create_pr_reason_cloud')
              : !localBridge?.createLocalPr
                ? t('chat.activity.create_pr_reason_unavailable')
                : undefined}
            prBusy={prBusy}
            prError={prError}
            prResult={prResult}
            permissionMode={permissionMode}
            sessionScopeKey={workspaceResetNonce}
            onCreatePr={(input) => void createPrFromPanel(input)}
            sideChats={sideChats
              .filter((chat) => chat.persisted)
              .map((chat) => ({
                id: chat.id,
                title: chat.title || t('chat.side_chat.untitled'),
                running: chat.running,
              }))}
            onOpenSideChat={openSideChatById}
            onNewSideChat={newSideChat}
            onDeleteSideChat={(id) => void deleteSideChat(id)}
            sideChatsLoading={sideChatsLoading}
            sideChatsError={sideChatsError}
            sources={activitySources}
            contextUsage={tokenUsage?.context
              ? tokenUsage : localContextUsage}
            contextEstimate={Boolean(localContextEstimate)}
            worktrees={local.isLocal ? local.worktrees : []}
            worktreeError={local.isLocal ? local.worktreeError : null}
            currentWorktreeBranch={local.worktreeBranch}
            running={local.running}
            onRemoveWorktree={local.isLocal
              ? (name, commitFirst) => local.removeWorktree(name, commitFirst)
              : undefined}
            sandboxUnavailable={Boolean(local.isLocal
              && local.sandboxStatus && !local.sandboxStatus.available)}
            sandboxWarnings={local.isLocal
              ? local.sandboxStatus?.warnings ?? [] : []}
            onOpenTab={openWorkspaceTabKind}
            shortcutLabel="⇧⌘A"
            t={t}
          />
        </div>
      )}
      {/* Right Sidebar Toggle Button — 始终吸附于整个视图最右侧顶部 */}
      {(!incognitoActive && !activeCapsule) && (
        <div className={cn("z-[220] absolute right-3 titlebar-no-drag flex items-center gap-1", (showHeader || alignSidebarToggleWithHeader) ? "top-0 h-14 border-b border-transparent" : "top-[4px]")}>
          {/* Fullscreen needs workspace content: the default entry list has
              nothing to enlarge, so the control only appears once a tab is
              open (and stays while fullscreen is active so it can be exited). */}
          {isRightSidebarOpen
            && (workspaceFullscreen || rightPanelTabCount > 0) && (
            <HeaderIconButton data-workspace-fullscreen-button
              aria-pressed={workspaceFullscreen}
              aria-label={t(workspaceFullscreen ? 'chat.workspace_tabs.fullscreen_exit' : 'chat.workspace_tabs.fullscreen_enter')}
              title={t(workspaceFullscreen ? 'chat.workspace_tabs.fullscreen_exit' : 'chat.workspace_tabs.fullscreen_enter')}
              onClick={() => setWorkspaceFullscreen(value => !value)}>
              {workspaceFullscreen ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
            </HeaderIconButton>
          )}
          <Tooltip disableHoverableContent>
            <TooltipTrigger asChild>
              <HeaderIconButton
                onClick={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  setIsRightSidebarOpen(previous => !previous);
                }}
                style={{ WebkitAppRegion: 'no-drag' } as any}
                aria-label={t(isRightSidebarOpen ? 'sidebar.collapseRight' : 'sidebar.expandRight')}
              >
                <SidebarToggleIcon side="right" expanded={isRightSidebarOpen} />
              </HeaderIconButton>
            </TooltipTrigger>
            <TooltipContent variant="inverse" side="bottom">{t(isRightSidebarOpen ? 'sidebar.collapseRight' : 'sidebar.expandRight')}</TooltipContent>
          </Tooltip>
        </div>
      )}
      <div data-chat-pane className={cn(
        "flex min-h-0 min-w-0 flex-1 flex-col relative overflow-hidden transition-colors duration-300",
        incognitoActive ? "rounded-2xl bg-background text-foreground" : "bg-card/40",
        // The header band is painted over this column, so its content starts
        // below it: the inset that used to sit on the window row now belongs
        // to the column, which lets the right column start at the window top.
        (showHeader || incognitoActive) && 'pt-14',
        workspaceFullscreen && !activeCapsule && 'hidden',
      )}>
        {/* Scoped to this column: the band and its border-b end on the right
            column's divider, and dragging the divider resizes the header's
            own content width instead of leaving the title running underneath
            the panel. */}
        {showHeader && !incognitoActive && (
          <header className={cn(
            UI_LAYER.navigation,
            'pointer-events-none absolute inset-x-0 top-0 flex h-14 items-center justify-between gap-3 border-b border-border bg-background pl-4',
            // The chat-scoped slots stay on this column's right edge whether
            // or not the right column is open, so the reserve is constant.
            'pr-32',
            reserveLeftSidebarToggle && 'md:pl-[124px]',
            reserveDesktopWindowControls && 'md:pl-32',
          )}>
            <ConversationHeader
              key={sessionId}
              sessionId={sessionId}
              conversation={conversation}
              shareLeafId={shareLeafId}
              shareOwner={user}
              link={getConversationLink}
              rename={onRenameConversation}
              memoryOff={Boolean(sessionId) && !sessionMemoryEnabled}
              shareable={!local.isLocal}
              remove={onDeleteConversation}
              update={onUpdateConversation}
            />
          </header>
        )}
        <AnimatePresence>
          {isDragging && (
            <motion.div
              key="drag-overlay"
              {...(reducedMotion ? { initial: false, animate: { opacity: 1 } } : { initial: { opacity: 0 }, animate: { opacity: 1 }, exit: { opacity: 0 } })}
              onDragLeave={handleDragLeave} onDrop={handleDrop}
              className="absolute inset-0 z-50 bg-primary/5 backdrop-blur-[2px] border-4 border-dashed border-primary/20 m-4 rounded-[40px] flex flex-col items-center justify-center text-primary"
            >
              <Plus className="w-12 h-12 mb-4" />
              <p className="text-xl font-bold font-display">{t('common.drag_drop')}</p>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Auto margins center the welcome/composer pair when it fits, and
            collapse to zero in short windows so the whole region can scroll. */}
        <div data-chat-body className={cn(
          "relative flex min-h-0 min-w-0 flex-1 flex-col",
          isEmptyConversation && "overflow-y-auto pt-6 pb-6"
        )}>
        <ConversationFind
          key={`find:${sessionId ?? 'new'}`}
          scrollRef={scrollRef}
          open={findOpen}
          focusRequest={findFocusRequest}
          belowHeader={showHeader || incognitoActive}
          close={closeFind}
        />
        <div
          ref={scrollRef}
          onScroll={handleScroll}
          className={cn(
            "px-4 md:px-8 scroll-smooth relative w-full",
            isEmptyConversation ? "mt-auto shrink-0" : "min-h-0 flex-1 overflow-y-auto py-4"
          )}
        >
          <div data-conversation-content className="max-w-[800px] mx-auto space-y-8">
            {historyBanners.map((banner) => (
              <div
                key={banner.key}
                role="alert"
                className={cn(
                  "flex items-center justify-between gap-3 rounded-xl border px-4 py-3 text-sm",
                  banner.tone === 'warning'
                    ? "border-status-warning/40 bg-status-warning-tint/10 text-status-warning"
                    : "border-destructive/40 bg-destructive/10 text-destructive",
                )}
              >
                <span className="flex items-center gap-2">
                  {banner.spinning && (
                    <span aria-hidden="true" className="h-3.5 w-3.5 shrink-0 animate-spin rounded-full border-2 border-current border-t-transparent" />
                  )}
                  {banner.text}
                </span>
                {banner.retry && (
                  <button
                    type="button"
                    onClick={banner.retry}
                    className="shrink-0 rounded-md border border-destructive/40 px-2.5 py-1 text-xs font-medium hover:bg-destructive/10"
                  >
                    {t('common.retry')}
                  </button>
                )}
              </div>
            ))}

            <AnimatePresence mode="popLayout" initial={false}>
              {historyLoading ? (
                // Blank while the history is on its way; the loading state is
                // announced for assistive tech without painting a placeholder.
                <p key="history-loading" aria-busy="true" className="sr-only" role="status">
                  {t('app_status.loading')}
                </p>
              ) : messages.length === 0 && historyBanners.length === 0 ? (
                /* 还原 EmptyState 在此处的渲染，但逻辑改为判断 messages */
                <EmptyState
                  key="empty-conversation"
                  t={t}
                  setLocalInput={setLocalInput}
                  onFormSubmit={handleSubmit}
                  showSuggestions={false}
                />
              ) : (
                <ChatMessageList
                  key="chat-messages"
                  messages={messages}
                  visibleMessages={visibleMessages}
                  pendingApproval={pendingApproval}
                  pendingInquiry={pendingInquiry}
                  isLoading={isLoading}
                  isLocalThinking={isLocalThinking}
                  error={displayError}
                  handleRetry={handleRetry}
                  messageProps={{
                    client: host.transport.api,
                    speakingId: speech.speakingId, onToggleSpeech: speech.toggle,
                    reducedMotion, t, getLocalizedName, copyToClipboard, copiedId,
                    messageFeedback, setMessageFeedback, handleRegenerate, startEditing,
                    editingMessageId, editText, setEditText, submitEdit, cancelEdit,
                    editError, handleRetry,
                    editCarriesAttachments: !local.isLocal,
                    setPreviewAttachment, previewAttachment, activeCapsule, setActiveCapsule,
                    sendMessage, branchIndex: branchMetadata.branchIndex,
                    totalBranches: branchMetadata.totalBranches, onBranchChange, isStopped,
                    onExtract: onExtractArtifact,
                    onRewindMessage: rewindAvailable
                      ? (message: { id: string }) => {
                          const turnIndex = local.turnIndexOf(message.id);
                          if (turnIndex >= 0) openRewind({ turnIndex });
                        }
                      : undefined,
                    onRevertCheckpoint: rewindAvailable
                      ? (checkpointId: string) => openRewind({ checkpointId })
                      : undefined,
                    revertUnavailable: !local.isLocal,
                    onOpenChanges: () => openWorkspaceTabKind('changes'),
                  }}
                />
              )}

            </AnimatePresence>

            {artifacts.length > 0 && (
              <div className="w-full space-y-2 pt-2">
                <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide">产物</p>
                {artifacts.map((a) => (
                  <ArtifactViewer
                    key={`${a.runId}:${a.artifactId}`}
                    fetchArtifact={host.transport.fetch}
                    runId={a.runId}
                    artifactId={a.artifactId}
                    name={a.name || 'artifact'}
                    contentType={a.contentType}
                  />
                ))}
              </div>
            )}

            {local.isLocal && local.runState.rewindWarnings.map((warning, index) => (
              <div
                key={`${warning.turnIndex}-${index}`}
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

            {local.isLocal && local.runState.warnings.map((warning, index) => (
              <div
                key={`warning-${index}`}
                className="rounded-md border border-status-warning/40 bg-status-warning/10 px-3 py-2 text-sm text-status-warning"
                role="status"
              >
                {warning}
              </div>
            ))}

            {local.isLocal && local.runState.approvals.map((ask) => {
              const inquirySteps = localInquirySteps(ask.toolName, ask.input);
              return inquirySteps ? (
                <InquiryWizardCard
                  key={ask.approvalId}
                  skillName={t('chat.run_inquiry.title')}
                  inquiries={inquirySteps}
                  onComplete={(answers) => local.answerApproval(
                    ask.approvalId, ask.toolName, true, {
                      inquiryResponse: { status: 'answered', answers },
                    })}
                  onCancel={() => local.answerApproval(
                    ask.approvalId, ask.toolName, true, {
                      inquiryResponse: { status: 'dismissed' },
                    })}
                />
              ) : ask.planReview ? (
                <PlanReviewCard
                  key={ask.approvalId}
                  plan={ask.planReview}
                  t={t}
                  submit={async (answers) => {
                    if (!answers) {
                      local.answerApproval(ask.approvalId, ask.toolName, false);
                    } else if (answers.decision === 'revise') {
                      local.answerApproval(ask.approvalId, ask.toolName, true, {
                        feedback: answers.feedback,
                      });
                    } else {
                      local.answerApproval(ask.approvalId, ask.toolName, true, {
                        mode: answers.mode === 'manual' || answers.mode === 'bypass' ? answers.mode : 'auto',
                      });
                    }
                  }}
                />
              ) : (
                <ApprovalCard
                  key={ask.approvalId}
                  requestId={ask.approvalId}
                  toolName={ask.toolName}
                  args={ask.input && typeof ask.input === 'object'
                    ? ask.input as Record<string, unknown> : undefined}
                  status="pending"
                  workspacePath={ask.workspacePath}
                  classifierNotice={ask.classifierNotice}
                  permissionNotice={ask.permissionNotice}
                  rulePattern={ask.rulePattern}
                  ruleUnavailableScopes={ask.rulePattern ? [] : ['session', 'persistent']}
                  expiresAt={ask.expiresAt}
                  expiredLabel={t('chat.local.approval_expired')}
                  onApprove={(note) => local.answerApproval(
                    ask.approvalId, ask.toolName, true, { feedback: note })}
                  onApproveAuto={(note) => {
                    local.answerApproval(ask.approvalId, ask.toolName, true,
                      { feedback: note, mode: 'auto' });
                    handleComposerPermissionModeChange('auto', true);
                  }}
                  onApproveAlways={(ruleScope, note) => local.answerApproval(
                    ask.approvalId, ask.toolName, true, { ruleScope, feedback: note })}
                  onReject={(feedback) => local.answerApproval(
                    ask.approvalId, ask.toolName, false, { feedback })}
                  className="mt-0 max-w-none shadow-none"
                />
              );
            })}
          </div>
        </div>

        {!isLoadingHistory && visibleMessages.length > 0 && (
          <ConversationThumbnails
            key={`thumbnails:${sessionId ?? 'new'}`}
            scrollRef={scrollRef}
            messages={visibleMessages}
            reducedMotion={reducedMotion}
            label={t('chat.thumbnails.label')}
            emptyPrompt={t('chat.thumbnails.emptyPrompt')}
          />
        )}

        {!pendingInquiry && !pendingApproval && activeInquiryPart && (
          <div className="w-full px-4 md:px-8 z-10">
            <div className="max-w-[800px] mx-auto relative flex flex-col justify-end pb-1">
              <InquiryWizardCard
                skillName={activeInquiryPart.result?.ui?.props?.skillName || activeInquiryPart.output?.ui?.props?.skillName}
                description={activeInquiryPart.result?.ui?.props?.description || activeInquiryPart.output?.ui?.props?.description}
                inquiries={activeInquiryPart.result?.ui?.props?.inquiries || activeInquiryPart.output?.ui?.props?.inquiries}
                onComplete={async (answers) => {
                  // Confirmation sync (local projection only; cloud todo is
                  // server-derived from AskUserQuestion evidence).
                  if (local.isLocal) setTodoPlanText(prev => prev
                    ? `${prev}\n- 确认：${Object.values(answers).flat().join('、')}`.slice(0, 4000)
                    : prev);
                  const props = activeInquiryPart.result?.ui?.props || activeInquiryPart.output?.ui?.props || {};
                  const inquiries = props.inquiries || [];
                  const requestId = props.requestId;

                  if (requestId) {
                    try {
                      await host.transport.api.post(`/api/chat/approvals/${requestId}/respond`, {
                        status: 'approved',
                        result: answers
                      });
                      // Remove activeInquiryPart after successful submit
                      // Since this is a blocking MCP request, we don't inject a message
                    } catch (err) {
                      console.error('Failed to submit MCP intent clarify:', err);
                    }
                  } else {
                    const formattedText = Object.entries(answers)
                      .map(([q, a]) => {
                        const inq = inquiries.find((i: any) => i.question === q);
                        const label = inq?.header || q;
                        const ansStr = Array.isArray(a) ? a.join(', ') : a;
                        return `Q: ${label}\\\nA: ${ansStr}`;
                      })
                      .join('\\\n');
                    sendMessage({ content: formattedText, role: 'user' });
                  }
                }}
                onCancel={async () => {
                  const props = activeInquiryPart.result?.ui?.props || activeInquiryPart.output?.ui?.props || {};
                  if (props.requestId) {
                    await host.transport.api.post(`/api/chat/approvals/${props.requestId}/respond`, { status: 'denied' });
                  } else {
                    sendMessage({ content: '已取消操作', role: 'user' });
                  }
                }}
              />
            </div>
          </div>
        )}

        {cliSyncReadOnly && (
          <div role="note" className="mx-auto w-full max-w-3xl px-4 pb-2">
            <div className="flex items-center gap-3 rounded-md border border-border bg-muted/60 px-3 py-2">
              <p className="flex-1 text-xs text-muted-foreground">
                {t('chat.cli_sync_readonly')}
              </p>
              <button
                type="button"
                disabled={forkPending}
                onClick={() => void forkAndContinue()}
                className="shrink-0 rounded-md border border-border bg-card px-2.5 py-1 text-xs font-medium hover:bg-muted disabled:opacity-50"
              >
                {t('chat.cli_sync_fork')}
              </button>
            </div>
          </div>
        )}

        {localReadOnly && (
          <div role="note" className="mx-auto w-full max-w-3xl px-4 pb-2">
            <p className="rounded-md border border-border bg-muted/60 px-3 py-2 text-xs text-muted-foreground">
              {t('chat.local_readonly')}
            </p>
          </div>
        )}

        <RunInteractionPanel interaction={runInteraction} t={t} onPermissionModeChange={(mode) => handleComposerPermissionModeChange(mode, true)} />

        {isPlanningActive(messages as never[], Boolean(pendingInquiry?.planReview)
          || local.runState.approvals.some(a => a.planReview)) && (
          <p role="status" data-planning-marker className="mx-auto w-full max-w-3xl px-4 pb-2 text-xs font-medium text-status-info">
            {t('chat.planning_marker')}
          </p>
        )}

        {memoryNotices.map((notice: any) => (
          <p key={`${notice.runId}:${notice.toolCallId}`} role="status"
            className="mx-auto w-full max-w-3xl px-4 pb-2 text-xs text-muted-foreground">
            {notice.action === 'saved'
              ? t(notice.sensitiveTopic
                ? 'chat.memory_sensitive_saved_notice'
                : 'chat.memory_saved_notice')
              : t('chat.memory_forgotten_notice', { count: notice.count ?? 1 })}
          </p>
        ))}
        {permissionNextTurn && (
          <p role="status" className="mx-auto w-full max-w-3xl px-4 pb-2 text-xs text-muted-foreground">
            {t('chat.permission_next_turn')}
          </p>
        )}
        {todoSnapshot && (
          <TodoBar snapshot={todoSnapshot} t={t}
            onConfirmStep={(stepId) => local.isLocal
              ? setTodoConfirmed(prev => [...new Set([...prev, stepId])])
              : void serverTodo.confirmStep(stepId)} />
        )}
        {local.isLocal && local.additionalDirectories.length > 0 && (
          <div className="mx-auto flex w-full max-w-3xl flex-wrap items-center gap-1.5 px-4 pb-2">
            <span className="text-xs text-muted-foreground">
              {t('chat.local.additional_folders')}
            </span>
            {local.additionalDirectories.map((directory) => (
              <span key={directory}
                className="inline-flex max-w-full items-center gap-1 rounded-full border border-border/60 px-2 py-0.5 text-xs text-muted-foreground">
                <span className="truncate" title={directory}>{directory}</span>
                <button type="button"
                  aria-label={t('chat.local.remove_folder', { path: directory })}
                  className="shrink-0 hover:text-foreground"
                  onClick={() => local.setAdditionalDirectories(
                    local.additionalDirectories.filter(
                      (entry) => entry !== directory))}>
                  ×
                </button>
              </span>
            ))}
          </div>
        )}
        {local.isLocal && attachments.length > 0 && (
          <p role="status" className="mx-auto w-full max-w-3xl px-4 pb-2 text-xs text-muted-foreground">
            {t('chat.local.attachments_notice')}
          </p>
        )}
        <div className={cn("shrink-0", isEmptyConversation && "mb-auto")}>
        <ChatInput
          client={host.transport.api}
          composerDisabled={composerReadOnly}
          composerDisabledPlaceholder={localReadOnly
            ? t('chat.local_readonly_placeholder') : undefined}
          localEnvironment={local.isLocal}
          localSandbox={local.isLocal ? local.sandboxStatus : undefined}
          tokenUsage={local.isLocal
            ? (tokenUsage?.context ? tokenUsage : localContextUsage ?? undefined)
            : tokenUsage}
          isEmpty={isEmptyConversation}
          localInput={localInput}
          setLocalInput={setLocalInput}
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
          queuedWaitingNetwork={!online && !local.isLocal}
          onCancelQueued={sendQueue.cancel}
          onRetryQueued={sendQueue.retry}
          isModelDropdownOpen={isModelDropdownOpen}
          setIsModelDropdownOpen={setIsModelDropdownOpen}
          isSearchMode={isSearchMode}
          setIsSearchMode={setIsSearchMode}
          isKnowledgeMode={isKnowledgeMode}
          setIsKnowledgeMode={setIsKnowledgeMode}
          onFormSubmit={handleSubmit}
          handleStop={handleStop}
          isLoading={isLoading}
          models={models}
          selectedModelId={selectedModelId}
          setSelectedModelId={setSelectedModelId}
          reasoningEffort={reasoningEffort}
          onReasoningEffortChange={supportsReasoningEffort ? setReasoningEffort : undefined}
          textAreaRef={textAreaRef}
          t={t}
          lastUserMessage={messages.filter(m => m.role === 'user').pop()?.content}
          setPreviewAttachment={handlePreviewAttachment}
          ghostText={ghostText}
          setGhostText={setGhostText}
          isPredicting={isPredicting}
          onMainTabChange={onMainTabChange}
          onOpenProject={onOpenProject}
          initialPermissionMode={reviewMode ?? permissionMode}
          onPermissionModeChange={handleComposerPermissionModeChange}
          workspacePath={effectiveLocalWorkspacePath}
          workspacePaths={workspacePaths}
          onWorkspacePathChange={handleWorkspacePathChange}
          workspaceFolderEditable={!sessionId && canSelectWorkspaceFolder}
          fileMentions={local.isLocal ? localFileMentions : cloudFileMentions}
          fileMentionsTruncated={local.isLocal
            ? localFileMentionsTruncated
            : cloudFileMentionsTruncated}
          localSkills={local.isLocal ? localSkills : undefined}
          skillsError={local.isLocal ? localSkillsError : undefined}
          onMentionFilesChange={handleMentionFilesChange}
          onAddFolder={local.isLocal && sessionId
            && localBridge?.pickLocalFolder
            ? () => void beginFolderChange('add') : undefined}
          onSwitchFolder={local.isLocal && sessionId
            && localBridge?.pickLocalFolder
            ? () => void beginFolderChange('switch') : undefined}
          environment={sessionId
            ? (local.isLocal || localReadOnly ? 'local' : 'cloud')
            : local.draftEnvironment}
          onEnvironmentChange={!sessionId && !incognitoActive
            ? (localBridge
              ? local.setDraftEnvironment
              // Web draft: the selector opens (cloud + host list /
              // connect hint); local options are disabled there, so
              // only cloud can be picked and nothing changes.
              : () => undefined)
            : undefined}
          environmentOptions={environmentOptions}
          environmentInContextBar={Boolean(localBridge)}
          hideContextControls={incognitoActive}
          environmentConnectHint={environmentConnectHint}
          cloudFolderControl={(
            <WorkspaceBindingChip
              key={sessionId ?? 'new'}
              sessionId={sessionId}
              client={host.transport.api}
              t={t}
              initialBinding={bindingInit?.sessionId === sessionId ? bindingInit.binding : null}
              initialBindingLoaded={!sessionId || bindingInit?.sessionId === sessionId}
              branchNotFoundCount={countBranchNotFound(data)}
              draftSelection={!sessionId && !incognitoActive ? draftRepository : null}
              onDraftSelect={!sessionId && !incognitoActive
                ? setDraftRepository : undefined}
            />
          )}
          memory={!local.isLocal && !composerReadOnly ? {
            enabled: incognitoActive
              ? false
              : sessionId ? sessionMemoryEnabled : !draftMemoryOff,
            locked: Boolean(sessionId) || incognitoActive
              || messages.length > 0,
            onChange: (enabled: boolean) => {
              if (!sessionId && !incognito) setDraftMemoryOff(!enabled);
            },
          } : undefined}
          branchControl={!sessionId && localBridge && local.branchPillVisible
            ? {
                label: local.branchPillLabel,
                branches: local.branches,
                selectedBranch: local.selectedBranch,
                worktreeEnabled: local.worktree,
                error: local.branchError ?? undefined,
                // Draft only: after the first message the branch
                // pill hides with environment/folder.
                onSelectBranch: !sessionId
                  ? local.setSelectedBranch : undefined,
                onWorktreeChange: !sessionId
                  ? local.setWorktree : undefined,
              }
            : undefined}
        />
        {incognitoActive && (
          <p role="status" className="mx-auto mt-3 w-full max-w-[800px] px-4 pb-4 text-center text-xs text-muted-foreground">
            {t('chat.incognito_active')}
          </p>
        )}
        </div>
        </div>
      </div>

      {folderChange && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-background/60 p-4"
          role="dialog" aria-modal="true"
          aria-label={t(folderChange.kind === 'add'
            ? 'chat.local.add_folder' : 'chat.local.switch_folder')}>
          <div className="w-full max-w-md rounded-2xl border border-border bg-background p-5 shadow-xl">
            <h2 className="text-base font-semibold">
              {t(folderChange.kind === 'add'
                ? 'chat.local.add_folder' : 'chat.local.switch_folder')}
            </h2>
            <p className="mt-2 break-all text-sm text-muted-foreground">
              {folderChange.path}
            </p>
            <p className="mt-2 text-sm text-muted-foreground">
              {t(folderChange.kind === 'add'
                ? 'chat.local.add_folder_desc'
                : 'chat.local.switch_folder_desc')}
            </p>
            {!folderChange.trusted && (
              <p className="mt-2 text-sm text-muted-foreground">
                {t('chat.local.folder_trust_desc')}
              </p>
            )}
            <div className="mt-4 flex justify-end gap-2">
              <button type="button" disabled={folderChangeBusy}
                className="rounded-full border border-border px-4 py-1.5 text-sm"
                onClick={() => setFolderChange(null)}>
                {t('common.cancel')}
              </button>
              <button type="button" disabled={folderChangeBusy}
                className="rounded-full bg-primary px-4 py-1.5 text-sm text-primary-foreground disabled:opacity-50"
                onClick={() => void confirmFolderChange()}>
                {t(folderChange.trusted
                  ? 'common.confirm' : 'chat.local.folder_trust_confirm')}
              </button>
            </div>
          </div>
        </div>
      )}

      <RewindDialog
        open={rewindTarget !== null}
        onOpenChange={(open) => {
          if (!open && !rewindBusy) {
            setRewindTarget(null);
            setRewindPreview(null);
            setRewindError(null);
          }
        }}
        t={t}
        preview={rewindPreview}
        limits={local.rewindList?.limits}
        turnIndex={rewindTarget && 'turnIndex' in rewindTarget
          ? rewindTarget.turnIndex : undefined}
        mode={rewindMode}
        onModeChange={setRewindMode}
        busy={rewindBusy}
        error={rewindError
          ? t('chat.rewind.failed', { message: rewindError }) : null}
        onConfirm={() => void confirmRewind()}
      />

      {/* Workspace tab bar (docs/specs/workspace-panels.md); the legacy side panes /
          aside column are deleted. Attachment preview is hosted by
          the Files tab; only the capsule panel below remains a
          separate surface (its home is still undecided, §5.3).
          The column's top row is always the window band, so the
          window-control inset applies whenever those controls can sit over
          it (fullscreen, and the draft titlebar). */}
      {!incognitoActive && (
        <WorkspaceTabs
          key={workspaceResetNonce}
          open={isRightSidebarOpen && !activeCapsule}
          onWidthChange={setRightPanelWidth}
          onTabCountChange={setRightPanelTabCount}
          fullscreen={workspaceFullscreen}
          titlebarInset={reserveDesktopWindowControls ? 'desktop'
            : reserveLeftSidebarToggle ? 'sidebar' : undefined}
          onFullscreenChange={setWorkspaceFullscreen}
          changesCount={changesCount}
          changesAdditions={changesTotals.additions}
          changesDeletions={changesTotals.deletions}
          openRequest={workspaceTabRequest}
          findRequest={workspaceFindRequest}
          availableKinds={availableKinds}
          keepKinds={previewAttachment ? ['files'] : []}
          emptyGuide={!started && !workspaceBound
            ? t(local.isLocal
              ? 'chat.workspace_tabs.draft_unbound_local'
              : 'chat.workspace_tabs.draft_unbound_cloud')
            : null}
          closeRequest={workspaceTabCloseRequest}
          onNewSideChat={newSideChat}
          sideChatTitles={Object.fromEntries(
            sideChats.map((chat) => [chat.id, chat.title]))}
          renderContent={renderWorkspaceTab}
          fileTabs={fileTabSummaries}
          activeFileTabId={activeFileTabId}
          onSelectFileTab={(id) => sendFileTabCommand('activate', id)}
          onCloseFileTab={(id) => sendFileTabCommand('close', id)}
          onReorderFileTab={(id, targetId) => sendFileTabCommand(
            'reorder', id, targetId)}
          onCloseTabs={(kinds) => {
            // Closing the terminal tab is the explicit end of the
            // shell; hiding/switching keeps it running.
            if (kinds.includes('terminal')) {
              terminalSessions.close(terminalSessionKey);
            }
            if (kinds.includes('files')) {
              // The pane unmounts with its file tabs; drop the
              // summaries so reopening Files never flashes stale
              // file pills from the closed pane.
              setFileTabSummaries([]);
              setActiveFileTabId(null);
            }
          }}
          t={t}
        />
      )}

      {/* Capsule panel: message-flow capsule anchor is unchanged and
          its expanded surface stays separate until §5.3 is decided;
          it is not the legacy aside (no meta/preview column). */}
      {!incognitoActive && activeCapsule && (
        <aside data-capsule-panel
          className="absolute bottom-0 right-0 top-0 z-40 flex h-full w-full flex-col overflow-hidden border-l border-border bg-background pt-14 lg:relative lg:w-[560px]">
          {/* ── Capsule Panel ── */}
          <motion.div
            {...(reducedMotion
              ? { initial: false, animate: { x: 0, opacity: 1 } }
              : { initial: { x: '100%', opacity: 0 }, animate: { x: 0, opacity: 1 }, exit: { x: '100%', opacity: 0 }, transition: { type: 'spring', damping: 25, stiffness: 200 } }
            )}
            className="flex-1 flex flex-col h-full bg-card"
          >
            <div className="px-4 py-3 border-b border-border/60 flex items-center justify-between bg-muted/50">
              <div className="flex items-center gap-2">
                <span className="font-bold text-sm text-foreground">
                  {activeCapsule.artifact ? '代码组件' : '交互胶囊'}
                </span>
                <span className="text-[10px] text-muted-foreground bg-border px-1.5 py-0.5 rounded-full">
                  {activeCapsule.artifact ? activeCapsule.artifact.language : activeCapsule.mcpApp ? 'mcp_app' : activeCapsule.uiKit?.uiType}
                </span>
              </div>
              <button
                onClick={() => setActiveCapsule(null)}
                className="p-1.5 hover:bg-muted rounded-lg transition-colors"
              >
                <CloseIcon className="w-4 h-4" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto bg-card">
              {activeCapsule.artifact ? (
                <div className="flex flex-col h-full">
                  <div className="flex items-center justify-between px-6 py-4 border-b border-border">
                    <h3 className="text-[15px] font-bold text-foreground">{activeCapsule.artifact.title}</h3>
                    <CopyCodeButton code={activeCapsule.artifact.content} />
                  </div>
                  <div className="flex-1 bg-[#0d0d0d] overflow-auto">
                    <CodeBlock
                      language={activeCapsule.artifact.language}
                      value={activeCapsule.artifact.content}
                      minimal={true}
                    />
                  </div>
                </div>
              ) : activeCapsule.mcpApp ? (
                <div className="p-4">
                  {(() => {
                    const descriptor = parseMcpAppDescriptor(activeCapsule.mcpApp);
                    if (!descriptor) return <p className="text-sm text-muted-foreground">第三方应用描述无效，已拒绝渲染。</p>;
                    return (
                      <McpAppHost
                        {...descriptor}
                        approvedToolInput={activeCapsule.toolInput ?? null}
                        toolResult={activeCapsule.toolResult}
                        onToolCall={(serverId, toolName, args) =>
                          dispatchUiAction(
                            { channel: 'tool_call', actionId: toolName, serverId, toolName, arguments: args },
                            {
                              onToolCall: (event) => callMcpAppTool(event.serverId, event.toolName, event.arguments),
                              onContextUpdate: () => undefined,
                              onMessage: () => undefined,
                            },
                          )}
                        onMessage={(content) => {
                          const text = typeof content === 'string' ? content : JSON.stringify(content);
                          if (local.isLocal) void local.send(text, undefined, { webSearch: isSearchMode, knowledge: isKnowledgeMode, memoryEnabled: localMemoryEnabled });
                          else sendMessage({ content: text, role: 'user' });
                        }}
                        onContextUpdate={(content) => {
                          pendingUiContextRef.current =
                            `[第三方应用上下文更新]\n${typeof content === 'string' ? content : JSON.stringify(content)}`;
                        }}
                      />
                    );
                  })()}
                </div>
              ) : (
                <div className="p-4">
                  <UIRenderer
                    uiKit={activeCapsule.uiKit}
                    onAction={(actionId, payload) => {
                      const event = cardActionToEvent(activeCapsule.uiKit?.uiType, actionId, payload);
                      if (!event) return;
                      void dispatchUiAction(event, {
                        onToolCall: (e) => callMcpAppTool(e.serverId, e.toolName, e.arguments),
                        onContextUpdate: (e) => {
                          pendingUiContextRef.current =
                            `[界面上下文更新]\n${typeof e.content === 'string' ? e.content : JSON.stringify(e.content)}`;
                        },
                        onMessage: (e) => {
                          if (local.isLocal) void local.send(e.content, undefined, { webSearch: isSearchMode, knowledge: isKnowledgeMode, memoryEnabled: localMemoryEnabled });
                          else sendMessage({ content: e.content, role: 'user' });
                        },
                      });
                    }}
                  />
                </div>
              )}
            </div>
          </motion.div>
        </aside>
      )}
    </motion.div>
  );
  return (
    <>
      {!incognitoActive && sessionView}
      {typeof document !== 'undefined' && createPortal(
        <AnimatePresence>{incognitoActive ? sessionView : null}</AnimatePresence>,
        document.body,
      )}
    </>
  );
}
