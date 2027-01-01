import { TooltipProvider, cn } from "@ocean/ui";
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  workspaceConfigurationSchema,
  workspaceRecordSchema,
  type WorkspaceConfiguration,
  type WorkspaceRecord,
  type WorkspaceSnapshot,
} from '@ocean/contracts';
import { Routes, Route, useLocation, useNavigate, useParams } from 'react-router-dom';
import {
  Sparkles,
  Cloud,
  Cpu,
  Menu,
} from 'lucide-react';
import { ChatSession, useIdentityChatHost, resolveDesktopApiInput, redirectUnauthorized } from '@ocean/ui/chat';
import { useTranslation } from 'react-i18next';
import { syncAppearancePreferences } from '@ocean/ui/lib/appearance-preferences';
import {
  MODEL_SELECTION_STORAGE_KEY,
  resolveInitialModelSelection,
  validateModelSelection,
} from '@ocean/ui/lib/model-selection';
import { SettingsDialog } from '@ocean/ui/components/Settings/SettingsDialog';
import { SkillLibrary } from '@ocean/ui/components/SkillLibrary';
import { KnowledgeBase } from '@ocean/ui/components/KnowledgeBase';
import { Projects } from '@ocean/ui/components/Projects';
import { AllChatsManager } from '@ocean/ui/components/AllChatsManager';
import { Sidebar } from '@ocean/ui/components/Sidebar';
import { ErrorBoundary } from '@ocean/ui/components/ErrorBoundary';
import { ReliabilityHost } from '@ocean/ui/components/ReliabilityHost';
import { WorkspaceShellSkeleton } from '@ocean/ui/components/WorkspaceShellSkeleton';
import { SettingsModal } from '@ocean/ui/components/SettingsModal';
import { AuthPage } from '@ocean/ui/components/AuthPage';
import { useConversations } from '@ocean/ui/lib/useConversations';
import { Toaster } from '@ocean/ui/components/GlobalToast';
import { api } from '@ocean/ui/lib/api-client';
import { SkillManager } from '@ocean/ui/components/SkillManager';
import { WorkProjection } from '@ocean/ui/components/WorkProjection';

import { WorkspaceProvider, useWorkspace } from '@ocean/ui/contexts/WorkspaceContext';
import type { LocalSessionBridge } from '@ocean/ui/lib/local-session';


declare const __OCEAN_WEB_URL__: string

type WorkspaceHostInfo = Pick<WorkspaceConfiguration, 'hostId' | 'platform'> & { name?: string };

type WorkspaceHostHealth = 'signed-out' | 'starting' | 'online' | 'reconnecting' | 'unauthorized' | 'unavailable';

interface LocalSandboxStatus {
  enabled: boolean;
  platform: 'macos' | 'windows' | 'wsl' | 'linux' | 'unknown';
  available: boolean;
  reason?: string;
}

interface LocalWorktreeInfo {
  name: string;
  path: string;
  branch: string;
  created: boolean;
}

interface LocalWorktreeEntry {
  name: string;
  path: string;
  branch: string | null;
  dirty: boolean;
  /** Directory deleted by hand; cleanup prunes the stale entry. */
  missing: boolean;
}

type LocalChatEvent =
  | {
      type: 'started';
      model: { id: string; provider: string };
      priceTier: 'peak' | 'offPeak';
      classifier: { wired: true; triggered: boolean };
      tools: string[];
      sandbox: LocalSandboxStatus;
      permissionMode?: 'manual' | 'auto' | 'bypass';
      worktree?: LocalWorktreeInfo;
    }
  | { type: 'text'; delta: string }
  | {
      type: 'tool';
      name: string;
      phase: 'call' | 'result';
      toolCallId?: string;
      ok?: boolean;
      structuredDiff?: unknown;
      path?: string;
    }
  | {
      type: 'approval-request'; approvalId: string; toolName: string; input: unknown;
      expiresAt?: number;
      planReview?: { text: string; digest: string };
      workspacePath?: string;
      rulePattern?: string;
      classifierNotice?: 'timeout' | 'unparseable' | 'unavailable'
        | 'disabled' | 'shadow' | 'paused';
    }
  | {
      type: 'classifier';
      record: {
        toolName: string;
        outcome: 'allow' | 'block' | 'fallback-ask' | 'shadow-allow' | 'shadow-block' | 'shadow-fallback';
        reason: string;
        model?: string;
        latencyMs: number;
        paused: boolean;
        consecutiveBlocks: number;
        totalBlocks: number;
        consecutiveNoVerdict?: number;
        stage?: 1 | 2;
      };
    }
  | { type: 'rewind-warning'; turnIndex: number; status: 'partial' | 'failed'; message: string }
  | { type: 'warning'; message: string }
  | { type: 'history-save-error'; sessionId: string; message: string }
  | { type: 'history-saved'; sessionId: string }
  | { type: 'completed'; text: string; model: { id: string; provider: string }; priceTier: 'peak' | 'offPeak' }
  | { type: 'error'; message: string; referencePath?: string };

interface LocalRuntimeStatus {
  model?: { id: string; provider: string };
  priceTier: 'peak' | 'offPeak';
  classifier: { wired: true; triggered: boolean };
  tools: string[];
  sandbox: LocalSandboxStatus;
  delegationError?: string;
  error?: string;
}

interface LocalRewindList {
  turns: Array<{
    turnIndex: number; promptPreview: string; createdAt: string;
    workspace: string; checkpointIds: string[]; files: string[];
    captureStatus: 'captured' | 'partial' | 'failed';
    captureError?: string; shellUsed?: boolean; expired?: boolean;
  }>;
  fork?: { turnIndex: number; retainedTurns: number; at: string };
  limits: {
    maxFileBytes: number; maxFilesPerChange: number;
    maxCheckpointBytes: number; maxCheckpointsRetained: number;
    retentionDays: number;
  };
  scopeNote: string;
}

interface LocalRewindPreview {
  restore: string[];
  remove: string[];
  conflicts: string[];
  conflictReasons: Record<string, string>;
  skipped: string[];
  failed: Array<{ file: string; reason: string }>;
  checkpointIds: string[];
  counts: { restored: number; skipped: number; failed: number };
  warnings: string[];
  scopeNote: string;
  mode?: 'both' | 'code' | 'conversation';
  conversationTruncated?: boolean;
  retainedTurns?: number;
}

type LocalBranchResult =
  | { status: 'branch'; branch: string; verified: true }
  | { status: 'detached'; branch: null; verified: false }
  | { status: 'not-a-repository'; branch: null; verified: false; reason: string }
  | { status: 'unavailable'; branch: null; verified: false; reason: string };

function getWorkspaceHostBridge() {
  return (window as Window & {
    api?: {
      getWorkspaceHostInfo?: () => Promise<{ info?: WorkspaceHostInfo; health: WorkspaceHostHealth } | null>;
      setWorkspaceHostSession?: (token: string | null) => Promise<void>;
      localChat?: (request: {
        requestId: string;
        prompt: string;
        history?: Array<{ role: 'user' | 'assistant'; content: string }>;
        sessionId?: string;
        parentSessionId?: string;
        workspace?: string;
        permissionMode?: 'manual' | 'auto' | 'bypass';
        modelId?: string;
        reasoningEffort?: 'low' | 'high' | 'max';
        worktree?: boolean;
        branch?: string;
        attachments?: Array<{
          name: string; mediaType: string;
          dataBase64?: string; referencePath?: string;
        }>;
        additionalDirectories?: string[];
        skillName?: string;
        webSearch?: boolean;
        knowledge?: boolean;
      }) => Promise<void>;
      listLocalSkills?: LocalSessionBridge['listLocalSkills'];
      cancelLocalChat?: (requestId: string) => Promise<void>;
      loadLocalHistory?: LocalSessionBridge['loadLocalHistory'];
      listLocalSessions?: LocalSessionBridge['listLocalSessions'];
      searchLocalSessions?: LocalSessionBridge['searchLocalSessions'];
      setLocalSessionArchived?: LocalSessionBridge['setLocalSessionArchived'];
      deleteLocalSession?: LocalSessionBridge['deleteLocalSession'];
      clearLocalSession?: LocalSessionBridge['clearLocalSession'];
      renameLocalSession?: LocalSessionBridge['renameLocalSession'];
      setLocalSessionPinned?: LocalSessionBridge['setLocalSessionPinned'];
      exportLocalSession?: LocalSessionBridge['exportLocalSession'];
      retryLocalHistorySave?: LocalSessionBridge['retryLocalHistorySave'];
      listLocalSideChats?: LocalSessionBridge['listLocalSideChats'];
      deleteLocalSideChat?: LocalSessionBridge['deleteLocalSideChat'];
      clearLocalSideChat?: LocalSessionBridge['clearLocalSideChat'];
      updateLocalSideChatDirectories?: LocalSessionBridge['updateLocalSideChatDirectories'];
      getLocalRuntimeStatus?: () => Promise<LocalRuntimeStatus>;
      getLocalMemorySensitiveTopics?: LocalSessionBridge['getLocalMemorySensitiveTopics'];
      setLocalMemorySensitiveTopics?: LocalSessionBridge['setLocalMemorySensitiveTopics'];
      respondLocalApproval?: (
        requestId: string,
        approvalId: string,
        approved: boolean,
        options?: { feedback?: string; mode?: 'manual' | 'auto' | 'bypass'; ruleScope?: 'session' | 'persistent' }
      ) => Promise<boolean>;
      getLocalBranch?: (workspacePath: string) => Promise<LocalBranchResult>;
      listLocalWorktrees?: (workspacePath: string) => Promise<LocalWorktreeEntry[]>;
      removeLocalWorktree?: LocalSessionBridge['removeLocalWorktree'];
      listLocalBranches?: LocalSessionBridge['listLocalBranches'];
      switchLocalBranch?: LocalSessionBridge['switchLocalBranch'];
      getLocalSessionWorktree?: LocalSessionBridge['getLocalSessionWorktree'];
      listLocalRewind?: (
        sessionId: string, workspace: string,
        additionalDirectories?: readonly string[]
      ) => Promise<LocalRewindList>;
      previewLocalRewind?: (
        sessionId: string, workspace: string,
        target: { turnIndex: number; mode?: 'both' | 'code' | 'conversation' } | { checkpointId: string },
        additionalDirectories?: readonly string[]
      ) => Promise<LocalRewindPreview>;
      applyLocalRewind?: (
        sessionId: string, workspace: string,
        target: { turnIndex: number; mode?: 'both' | 'code' | 'conversation' } | { checkpointId: string },
        additionalDirectories?: readonly string[]
      ) => Promise<LocalRewindPreview>;
      onLocalChatEvent?: (
        listener: (payload: { requestId: string; event: LocalChatEvent }) => void
      ) => () => void;
      startLocalTerminal?: LocalSessionBridge['startLocalTerminal'];
      writeLocalTerminal?: LocalSessionBridge['writeLocalTerminal'];
      resizeLocalTerminal?: LocalSessionBridge['resizeLocalTerminal'];
      interruptLocalTerminal?: LocalSessionBridge['interruptLocalTerminal'];
      killLocalTerminal?: LocalSessionBridge['killLocalTerminal'];
      snapshotLocalTerminal?: LocalSessionBridge['snapshotLocalTerminal'];
      onLocalTerminalEvent?: LocalSessionBridge['onLocalTerminalEvent'];
      listLocalFiles?: LocalSessionBridge['listLocalFiles'];
      getLocalGitChanges?: LocalSessionBridge['getLocalGitChanges'];
      revertLocalGitChange?: LocalSessionBridge['revertLocalGitChange'];
      searchLocalFiles?: LocalSessionBridge['searchLocalFiles'];
      cancelLocalFileSearch?: LocalSessionBridge['cancelLocalFileSearch'];
      readLocalFile?: LocalSessionBridge['readLocalFile'];
      writeLocalFile?: LocalSessionBridge['writeLocalFile'];
      openLocalFileExternal?: LocalSessionBridge['openLocalFileExternal'];
      listLocalExternalEditors?: LocalSessionBridge['listLocalExternalEditors'];
      openLocalFileInEditor?: LocalSessionBridge['openLocalFileInEditor'];
      revealLocalFile?: LocalSessionBridge['revealLocalFile'];
      checkLocalWorkspaceTrust?: LocalSessionBridge['checkLocalWorkspaceTrust'];
      getLocalDevServer?: LocalSessionBridge['getLocalDevServer'];
      startLocalDevServer?: LocalSessionBridge['startLocalDevServer'];
      saveAllLocalDevServers?: LocalSessionBridge['saveAllLocalDevServers'];
      stopLocalDevServer?: LocalSessionBridge['stopLocalDevServer'];
      restartLocalDevServer?: LocalSessionBridge['restartLocalDevServer'];
      getLocalSimulator?: LocalSessionBridge['getLocalSimulator'];
      bootLocalSimulator?: LocalSessionBridge['bootLocalSimulator'];
      shutdownLocalSimulator?: LocalSessionBridge['shutdownLocalSimulator'];
      openLocalSimulatorApp?: LocalSessionBridge['openLocalSimulatorApp'];
      screenshotLocalSimulator?: LocalSessionBridge['screenshotLocalSimulator'];
      startLocalSimulatorRecording?: LocalSessionBridge['startLocalSimulatorRecording'];
      stopLocalSimulatorRecording?: LocalSessionBridge['stopLocalSimulatorRecording'];
      eraseLocalSimulator?: LocalSessionBridge['eraseLocalSimulator'];
      getLocalSimulatorPasteboard?: LocalSessionBridge['getLocalSimulatorPasteboard'];
      setLocalSimulatorPasteboard?: LocalSessionBridge['setLocalSimulatorPasteboard'];
      clearLocalBrowserData?: LocalSessionBridge['clearLocalBrowserData'];
      openLocalXcode?: LocalSessionBridge['openLocalXcode'];
      getLocalPrStatus?: LocalSessionBridge['getLocalPrStatus'];
      createLocalPr?: LocalSessionBridge['createLocalPr'];
      openFolderPicker?: () => Promise<{
        success: boolean; path?: string; canceled?: boolean;
      }>;
    };
  }).api;
}

function toWorkspaceSnapshot(workspace: WorkspaceRecord): WorkspaceSnapshot {
  return {
    schemaVersion: 1,
    workspaceId: workspace.id,
    workspaceRevision: workspace.revision,
    name: workspace.name,
    hostId: workspace.hostId,
    platform: workspace.platform,
    roots: workspace.roots,
    cwd: workspace.cwd,
    worktree: workspace.worktree,
  };
}

const isCurrentDesktopToken = (token: string | null) => localStorage.getItem('ocean_auth_token') === token;

function AppContent() {
  const { id: sessionIdFromUrl } = useParams<{ id?: string }>();
  
  // ── Global Authentication & Identity State ──
  const [token, setToken] = useState<string | null>(() => localStorage.getItem('ocean_auth_token'));
  const [user, setUser] = useState<any>(null);
  const desktopChatHost = useIdentityChatHost(token, token, resolveDesktopApiInput, redirectUnauthorized, isCurrentDesktopToken);

  return (
    <TooltipProvider delayDuration={0}>
      <WorkspaceProvider key={token ?? 'signed-out'} token={token} client={desktopChatHost.transport.api}>
        <AppInternal key={token ?? "signed-out"}
          desktopChatHost={desktopChatHost}
          token={token} 
        setToken={setToken} 
        user={user} 
        setUser={setUser} 
        sessionIdFromUrl={sessionIdFromUrl}
      />
      </WorkspaceProvider>
    </TooltipProvider>
  );
}

function AppInternal({ token, setToken, user, setUser, sessionIdFromUrl, desktopChatHost }: any) {

  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const location = useLocation();
  const { activeProject, setActiveProjectId } = useWorkspace();

  const [activeTab, setActiveTab] = useState(() => {
    const saved = localStorage.getItem('ocean_active_tab');
    if (saved === 'code') return 'workflows';
    return saved || 'chat';
  });
  const handleMainTabChange = useCallback((id: string) => {
    if (id === 'projects') setActiveProjectId(null);
    setActiveTab(id);
  }, [setActiveProjectId]);
  const openProject = useCallback((id: string) => {
    setActiveProjectId(id);
    setActiveTab('projects');
  }, [setActiveProjectId]);
  useEffect(() => {
    localStorage.setItem('ocean_active_tab', activeTab);
  }, [activeTab]);

  const [isSettingsOpen, setIsSettingsOpen] = useState(false); // Used for UserMenu Popover
  const accountMenuCloseTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelAccountMenuClose = useCallback(() => {
    if (accountMenuCloseTimer.current !== null) {
      clearTimeout(accountMenuCloseTimer.current);
      accountMenuCloseTimer.current = null;
    }
  }, []);
  const openAccountMenu = useCallback(() => {
    cancelAccountMenuClose();
    setIsSettingsOpen(true);
  }, [cancelAccountMenuClose]);
  const scheduleAccountMenuClose = useCallback(() => {
    cancelAccountMenuClose();
    accountMenuCloseTimer.current = setTimeout(() => {
      accountMenuCloseTimer.current = null;
      setIsSettingsOpen(false);
    }, 250);
  }, [cancelAccountMenuClose]);
  useEffect(() => cancelAccountMenuClose, [cancelAccountMenuClose]);
  const [isMainSettingsOpen, setIsMainSettingsOpen] = useState(false); // Used for Settings Dialog Modal
  // Seeded by the preload's synchronous read: a window that is already
  // fullscreen (reload, dev refresh) paints at the fullscreen position on the
  // first frame instead of sliding there once the IPC round trip resolves.
  const [isFullscreen, setIsFullscreen] = useState(
    () => (window as any).api?.initialWindowState?.fullscreen === true
  );
  const [isSidebarOpen, setIsSidebarOpen] = useState(false);
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(() => {
    const saved = localStorage.getItem('ocean_sidebar_collapsed');
    return saved === 'true';
  });
  useEffect(() => {
    const ipc = (window as any).electron?.ipcRenderer;
    if (!ipc) return;

    let active = true;
    const onFullscreenChange = (_event: unknown, fullscreen: boolean) => {
      active = false;
      setIsFullscreen(fullscreen);
    };
    ipc.on('fullscreen-change', onFullscreenChange);
    void ipc.invoke('is-fullscreen').then((fullscreen: boolean) => {
      if (active) setIsFullscreen(fullscreen);
    }).catch(() => {
      // The main process can still report subsequent fullscreen changes.
    });

    return () => {
      active = false;
      ipc.removeListener('fullscreen-change', onFullscreenChange);
    };
  }, []);

  // Settings-page mode = new-session default (#2), pulled from the
  // Gateway; saving in settings updates it via callback.
  const [defaultPermissionMode, setDefaultPermissionMode] =
    useState<'manual' | 'auto' | 'bypass'>('auto');
  useEffect(() => {
    if (!token) return;
    let active = true;
    void api.get<any>('/api/permissions/mode')
      .then((data) => {
        if (active && (data?.mode === 'manual' || data?.mode === 'auto' || data?.mode === 'bypass')) {
          setDefaultPermissionMode(data.mode);
        }
      })
      .catch(() => { /* keep current default */ });
    return () => { active = false; };
  }, [token]);
  const [models, setModels] = useState<any[]>([]);
  // A2: auto is the default; only an explicit pick locks a concrete
  // model. A stored v2 choice wins over the settings preference.
  const [storedModelId] = useState(() => {
    try { return localStorage.getItem(MODEL_SELECTION_STORAGE_KEY); } catch { return null; }
  });
  const [selectedModelId, setSelectedModelIdState] = useState(() =>
    resolveInitialModelSelection({ storedModelId }));
  // The settings preference applies only until the user picks a model
  // themselves (a stored v2 choice already counts as their pick).
  const userPickedModelRef = useRef(Boolean(storedModelId));
  const setSelectedModelId = useCallback((modelId: string) => {
    userPickedModelRef.current = true;
    setSelectedModelIdState(modelId);
  }, []);
  const [workspaceHostInfo, setWorkspaceHostInfo] = useState<WorkspaceHostInfo | null>(null);
  const [workspaceHostHealth, setWorkspaceHostHealth] = useState<WorkspaceHostHealth>('starting');
  const [workspaces, setWorkspaces] = useState<WorkspaceRecord[]>([]);
  const [workspacesLoaded, setWorkspacesLoaded] = useState(false);
  const workspaceCreationRequests = useRef(new Map<string, Promise<WorkspaceSnapshot>>());

  useEffect(() => {
    const bridge = getWorkspaceHostBridge();
    if (!bridge?.setWorkspaceHostSession || !bridge.getWorkspaceHostInfo) return;
    let active = true;
    const refresh = async () => {
      try {
        const status = await bridge.getWorkspaceHostInfo?.();
        if (!active || !status) return;
        setWorkspaceHostInfo(status.info ?? null);
        setWorkspaceHostHealth(status.health);
      } catch {
        if (active) setWorkspaceHostHealth('unavailable');
      }
    };
    void bridge.setWorkspaceHostSession(token).then(refresh).catch(() => {
      if (active) setWorkspaceHostHealth('unavailable');
    });
    const timer = token ? window.setInterval(refresh, 2000) : undefined;
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [token]);

  useEffect(() => {
    let active = true;
    setWorkspacesLoaded(false);
    if (!token) {
      setWorkspaces([]);
      setWorkspacesLoaded(true);
      return;
    }

    void api.get<any>('/api/workspaces').then(response => {
      if (!response?.success || !Array.isArray(response.data)) {
        throw new Error('Workspace catalog returned an invalid response.');
      }
      const records = workspaceRecordSchema.array().parse(response.data);
      if (active) {
        setWorkspaces(records);
        setWorkspacesLoaded(true);
      }
    }).catch(error => {
      console.error('[Workspace] failed to load Workspace catalog:', error);
    });
    return () => {
      active = false;
    };
  }, [token]);

  const handleWorkspacePathChange = useCallback(async (
    path: string | undefined,
  ): Promise<WorkspaceSnapshot | undefined> => {
    if (!path) return undefined;

    const hostInfo = workspaceHostInfo;
    if (!hostInfo) throw new Error('Local Workspace Host identity is unavailable.');
    const assertAccount = () => {
      if (localStorage.getItem('ocean_auth_token') !== token) {
        throw new Error('Desktop account changed.');
      }
    };
    assertAccount();

    let catalog = workspaces;
    if (!workspacesLoaded) {
      const response = await api.get<any>('/api/workspaces');
      if (!response?.success || !Array.isArray(response.data)) {
        throw new Error('Workspace catalog returned an invalid response.');
      }
      assertAccount();
      catalog = workspaceRecordSchema.array().parse(response.data);
      setWorkspaces(catalog);
      setWorkspacesLoaded(true);
    }

    const existing = catalog.find(workspace =>
      workspace.hostId === hostInfo?.hostId &&
      workspace.roots.some(root => root.role === 'primary' && root.path === path),
    );
    if (existing) return toWorkspaceSnapshot(existing);

    const requestKey = `${hostInfo.hostId}\0${path}`;
    const inFlight = workspaceCreationRequests.current.get(requestKey);
    if (inFlight) return inFlight;

    const name = path.split(/[\\/]/).filter(Boolean).pop() || path;
    const rootId = crypto.randomUUID();
    const configuration = workspaceConfigurationSchema.parse({
      name,
      hostId: hostInfo.hostId,
      platform: hostInfo.platform,
      roots: [{ id: rootId, label: name, path, role: 'primary', access: 'read_write' }],
      cwd: { rootId, relativePath: '.' },
      worktree: { enabled: false },
    });
    const createRequest = (async () => {
      const response = await api.post<any>('/api/workspaces', configuration);
      if (!response?.success || !response.data) {
        throw new Error('Workspace configuration was not saved.');
      }
      assertAccount();
      const created = workspaceRecordSchema.parse(response.data);
      setWorkspaces(previous => [created, ...previous.filter(item => item.id !== created.id)]);
      return toWorkspaceSnapshot(created);
    })();
    workspaceCreationRequests.current.set(requestKey, createRequest);
    try {
      return await createRequest;
    } finally {
      workspaceCreationRequests.current.delete(requestKey);
    }
  }, [token, workspaceHostInfo, workspaces, workspacesLoaded]);

  const toggleSidebar = () => {
    setIsSidebarCollapsed((current) => {
      const newState = !current;
      localStorage.setItem('ocean_sidebar_collapsed', String(newState));
      return newState;
    });
  };

  const handleLoginSuccess = (newToken: string, userData: any) => {
    localStorage.setItem('ocean_auth_token', newToken);
    localStorage.setItem('ocean_user_id', userData.workId);
    setToken(newToken);
    setUser(userData);
  };

  const handleLogout = () => {
    void api.post('/api/auth/logout').catch(() => {});
    void getWorkspaceHostBridge()?.setWorkspaceHostSession?.(null).catch(() => {});
    localStorage.removeItem('ocean_auth_token');
    localStorage.removeItem('ocean_user_id');
    setToken(null);
    setUser(null);
    navigate('/');
  };

  // Stable bridge identity: consumers key effects on it, and a
  // fresh object per render reset the local message flow.
  const localBridge = useMemo(() => {
    const bridge = getWorkspaceHostBridge();
    return bridge?.localChat && bridge.cancelLocalChat
      && bridge.respondLocalApproval && bridge.onLocalChatEvent
      ? {
          localChat: bridge.localChat,
          getLocalRuntimeStatus: bridge.getLocalRuntimeStatus,
          getLocalMemorySensitiveTopics:
            bridge.getLocalMemorySensitiveTopics,
          setLocalMemorySensitiveTopics:
            bridge.setLocalMemorySensitiveTopics,
          cancelLocalChat: bridge.cancelLocalChat,
          loadLocalHistory: bridge.loadLocalHistory,
          listLocalSessions: bridge.listLocalSessions,
          searchLocalSessions: bridge.searchLocalSessions,
          setLocalSessionArchived: bridge.setLocalSessionArchived,
          deleteLocalSession: bridge.deleteLocalSession,
          clearLocalSession: bridge.clearLocalSession,
          renameLocalSession: bridge.renameLocalSession,
          setLocalSessionPinned: bridge.setLocalSessionPinned,
          exportLocalSession: bridge.exportLocalSession,
          retryLocalHistorySave: bridge.retryLocalHistorySave,
          listLocalSideChats: bridge.listLocalSideChats,
          deleteLocalSideChat: bridge.deleteLocalSideChat,
          clearLocalSideChat: bridge.clearLocalSideChat,
          updateLocalSideChatDirectories: bridge.updateLocalSideChatDirectories,
          respondLocalApproval: bridge.respondLocalApproval,
          onLocalChatEvent: bridge.onLocalChatEvent,
          listLocalWorktrees: bridge.listLocalWorktrees,
          removeLocalWorktree: bridge.removeLocalWorktree,
          listLocalBranches: bridge.listLocalBranches,
          switchLocalBranch: bridge.switchLocalBranch,
          getLocalSessionWorktree: bridge.getLocalSessionWorktree,
          listLocalRewind: bridge.listLocalRewind,
          previewLocalRewind: bridge.previewLocalRewind,
          applyLocalRewind: bridge.applyLocalRewind,
          startLocalTerminal: bridge.startLocalTerminal,
          writeLocalTerminal: bridge.writeLocalTerminal,
          resizeLocalTerminal: bridge.resizeLocalTerminal,
          interruptLocalTerminal: bridge.interruptLocalTerminal,
          killLocalTerminal: bridge.killLocalTerminal,
          snapshotLocalTerminal: bridge.snapshotLocalTerminal,
          onLocalTerminalEvent: bridge.onLocalTerminalEvent,
          listLocalFiles: bridge.listLocalFiles,
          getLocalGitChanges: bridge.getLocalGitChanges,
          revertLocalGitChange: bridge.revertLocalGitChange,
          searchLocalFiles: bridge.searchLocalFiles,
          cancelLocalFileSearch: bridge.cancelLocalFileSearch,
          readLocalFile: bridge.readLocalFile,
          writeLocalFile: bridge.writeLocalFile,
          openLocalFileExternal: bridge.openLocalFileExternal,
          listLocalExternalEditors: bridge.listLocalExternalEditors,
          openLocalFileInEditor: bridge.openLocalFileInEditor,
          revealLocalFile: bridge.revealLocalFile,
          checkLocalWorkspaceTrust:
            bridge.checkLocalWorkspaceTrust,
          getLocalDevServer: bridge.getLocalDevServer,
          startLocalDevServer: bridge.startLocalDevServer,
          saveAllLocalDevServers: bridge.saveAllLocalDevServers,
          stopLocalDevServer: bridge.stopLocalDevServer,
          restartLocalDevServer: bridge.restartLocalDevServer,
          getLocalSimulator: bridge.getLocalSimulator,
          bootLocalSimulator: bridge.bootLocalSimulator,
          shutdownLocalSimulator: bridge.shutdownLocalSimulator,
          openLocalSimulatorApp: bridge.openLocalSimulatorApp,
          screenshotLocalSimulator: bridge.screenshotLocalSimulator,
          startLocalSimulatorRecording:
            bridge.startLocalSimulatorRecording,
          stopLocalSimulatorRecording: bridge.stopLocalSimulatorRecording,
          eraseLocalSimulator: bridge.eraseLocalSimulator,
          getLocalSimulatorPasteboard: bridge.getLocalSimulatorPasteboard,
          setLocalSimulatorPasteboard: bridge.setLocalSimulatorPasteboard,
          clearLocalBrowserData: bridge.clearLocalBrowserData,
          openLocalXcode: bridge.openLocalXcode,
          getLocalPrStatus: bridge.getLocalPrStatus,
          createLocalPr: bridge.createLocalPr,
          listLocalSkills: bridge.listLocalSkills,
          pickLocalFolder: bridge.openFolderPicker
            ? async () => {
                const result =
                  await bridge.openFolderPicker!();
                return result.success && result.path
                  ? result.path : null;
              }
            : undefined,
        }
      : undefined;
  }, [workspaceHostHealth]);

  // ── Server-First 会话管理 ──
  const {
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
  } = useConversations({
    client: desktopChatHost.transport.api,
    token,
    sessionId: sessionIdFromUrl ?? null,
    navigate,
    onAuthExpired: handleLogout,
    onUserProfile: setUser,
    t,
    localSessions: localBridge,
    homePath: '/',
  });

  // Node coming online late self-heals the merged list (docs/specs/session-reliability.md).
  const previousHealthRef = useRef(workspaceHostHealth);
  useEffect(() => {
    const previous = previousHealthRef.current;
    previousHealthRef.current = workspaceHostHealth;
    if (previous !== 'online' && workspaceHostHealth === 'online') {
      void refreshConversations();
    }
  }, [refreshConversations, workspaceHostHealth]);

  const localWorkspaces = workspaceHostInfo
    ? workspaces.filter(workspace => workspace.hostId === workspaceHostInfo.hostId)
    : [];
  const workspaceSnapshots = localWorkspaces.map(toWorkspaceSnapshot);
  const workspacePaths = Array.from(new Set(
    localWorkspaces.flatMap(workspace =>
      workspace.roots
        .filter(root => root.role === 'primary')
        .map(root => root.path),
    ),
  ));

  // Unified entry: one conversation list across spaces; the sidebar
  // filter narrows it. Existing sessions keep their spaceId server-side.
  const currentSpaceId = conversations.find((c) => c.id === sessionIdFromUrl)?.spaceId ?? 'work';

  // Apply the same appearance preferences in both hosts after hydration.
  useEffect(() => {
    return syncAppearancePreferences(user?.preferences, i18n);
  }, [user?.preferences?.theme, user?.preferences?.language, i18n]);

  useEffect(() => {
    if (activeTab === 'chat') return;
    const tabNames: Record<string, string> = {
      library: t('sidebar.library'),
      workflows: t('sidebar.workflows'),
      projects: t('sidebar.projects') || 'Projects',
      settings: t('settings.title'),
      all_chats: t('sidebar.all_chats'),
    };
    const name = tabNames[activeTab] || activeTab.charAt(0).toUpperCase() + activeTab.slice(1);
    document.title = `Ocean - ${name}`;
  }, [activeTab, t]);

  const handleDeleteChat = (id: string) => {
    handleDeleteConversations([id]);
  };

  const loadConversationAndActivate = (id: string) => {
    loadConversation(id);
    setActiveTab('chat');
  };

  const handleNewChatAndActivate = () => {
    handleNewChat();
    setActiveTab('chat');
  };

  useEffect(() => {
    if (!userPickedModelRef.current && user?.preferences?.defaultModel) {
      setSelectedModelIdState(
        validateModelSelection(user.preferences.defaultModel, models.map((m: any) => m.id)));
    }
    // Only the preference arriving matters; catalog changes validate below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.preferences?.defaultModel]);

  useEffect(() => {
    if (userPickedModelRef.current && selectedModelId) {
      try {
        localStorage.setItem(MODEL_SELECTION_STORAGE_KEY, selectedModelId);
      } catch { /* storage unavailable */ }
    }
  }, [selectedModelId]);

  // 动态获取可用模型
  useEffect(() => {
    const fetchModels = async () => {
      try {
        const json = await api.get<any>('/api/chat/models');
        const data = Array.isArray(json) ? json : (json.models || []);

        const iconMap: Record<string, any> = {
          'Sparkles': Sparkles,
          'Cloud': Cloud,
          'Cpu': Cpu,
          'Zap': Sparkles, // fallback for Zap icon
        };
        const formattedModels = data.map((m: any) => ({
          ...m,
          icon: iconMap[m.icon] || Sparkles
        }));

        setModels(formattedModels);

        // Catalog validation only checks concrete selections; auto
        // stays auto and an invalid concrete pick falls back to auto.
        setSelectedModelIdState((currentModelId) =>
          validateModelSelection(currentModelId, formattedModels.map((m: any) => m.id)));
      } catch (err) {
        console.error('Failed to fetch models:', err);
      }
    };
    if (token) fetchModels();
  }, [token, user?.preferences?.defaultModel]);

  if (!token) {
    return (
      <>
        <Toaster />
        <AuthPage onLoginSuccess={handleLoginSuccess} />
      </>
    );
  }

  if (!isInitialized || workspaceHostHealth === 'starting' || workspaceHostHealth === 'reconnecting') {
    return (
      <WorkspaceShellSkeleton
        page={activeProject?.id ? 'project_detail' : activeTab}
        label={t('app_status.loading')}
        isElectron
        isFullscreen={isFullscreen}
        sidebarCollapsed={isSidebarCollapsed}
      />
    );
  }

  return (
    <div className="flex h-screen w-full bg-muted font-sans selection:bg-primary/10 selection:text-primary">
      <Toaster />
      <ReliabilityHost
        surface="desktop"
        onOpenSession={loadConversationAndActivate}
      />
      {/* 1. 侧边栏 (Fixed App Shell) */}
      <ErrorBoundary compact>
      <Sidebar
        resourceClient={desktopChatHost.transport.api}
        isOpen={isSidebarOpen}
        onClose={() => setIsSidebarOpen(false)}
        isCollapsed={isSidebarCollapsed}
        isFullscreen={isFullscreen}
        isElectron
        onToggle={toggleSidebar}
        activeMainTab={activeTab}
        onMainTabChange={handleMainTabChange}
        onOpenProject={openProject}
        onOpenSettings={openAccountMenu}
        onAccountMenuEnter={openAccountMenu}
        onAccountMenuLeave={scheduleAccountMenuClose}
        onNewChat={handleNewChatAndActivate}
        conversations={conversations}
        currentChatId={sessionIdFromUrl ?? null}
        onLoadConversation={loadConversationAndActivate}
        onRenameConversation={handleRenameChat}
        onDeleteConversation={handleDeleteChat}
        onPinConversation={(id, pinned) => { void updateConversationMetadata(id, { pinned }).catch(console.error); }}
        archivedConversations={archivedConversations}
        listError={listError}
        actionError={actionError}
        onRetryList={() => { void refreshConversations(); }}
        onRetryAction={() => { void retryAction(); }}
        onArchiveConversation={(id) => { void archiveConversation(id); }}
        onRestoreConversation={(id) => { void restoreConversation(id); }}
        onExportConversation={(id) => { void exportConversation(id); }}
        onSearchConversations={searchConversations}
        user={user}
        onLogout={handleLogout}
        token={token}
      />
      </ErrorBoundary>
      {/* Reserve the fixed navigation's space in the app layout. The width
          snaps: an animated spacer re-wraps the conversation text on every
          frame while the sidebar opens or closes. */}
      <div aria-hidden="true" className={cn(
        "hidden shrink-0 md:block",
        isSidebarCollapsed ? "w-0" : "w-64",
      )} />
      {/* 2. 主区域 (Fluid Workspace) */}
      <main className={cn(
        "flex min-w-0 flex-1 flex-col relative h-screen overflow-hidden"
      )}>
        {/* Mobile Header */}
        <div className="md:hidden flex items-center justify-between p-3 border-b border-border bg-card shrink-0 z-30">
          <button
            onClick={() => setIsSidebarOpen(true)}
            className="p-2 -ml-2 text-muted-foreground hover:bg-muted rounded-lg transition-colors"
          >
            <Menu className="w-5 h-5" />
          </button>
          <span className="font-display font-bold text-foreground text-lg">Ocean</span>
          <div className="w-9" />
        </div>

        {/* Main Content Area */}
        <ErrorBoundary resetKeys={[activeTab, sessionIdFromUrl]}>
        <div className="flex-1 flex overflow-hidden">
          {activeTab === 'chat' || !activeTab ? (
            <div className="flex-1 flex flex-col relative overflow-hidden">
              <ChatSession
                host={desktopChatHost}
                navigation={{
                  navigate,
                  pathname: location.pathname,
                  state: location.state,
                  key: location.key,
                  clearState: () => navigate(location.pathname, { replace: true, state: {} }),
                }}
                sessionId={sessionIdFromUrl ?? null}
                initialMessages={currentMessages}
                models={models}
                selectedModelId={selectedModelId}
                setSelectedModelId={setSelectedModelId}
                token={token}
                user={user}
                spaceId={currentSpaceId}
                workspacePaths={workspacePaths}
                workspaceSnapshots={workspaceSnapshots}
                workspaceHost={{ hostId: workspaceHostInfo?.hostId, health: workspaceHostHealth, name: workspaceHostInfo?.name }}
                onWorkspacePathChange={handleWorkspacePathChange}
                canSelectWorkspaceFolder
                localBridge={localBridge}
                createSession={createSession}
                onStreamFinished={onStreamFinished}
                onRenameConversation={(id, title) => handleRenameChat(id, title, true)}
                conversation={[...conversations, ...archivedConversations].find(chat => chat.id === sessionIdFromUrl)}
                onUpdateConversation={updateConversationMetadata}
                onDeleteConversation={deleteConversation}
                getConversationLink={(id) => new URL(`/app/chat/${encodeURIComponent(id)}`, __OCEAN_WEB_URL__).href}
                reserveDesktopWindowControls={isSidebarCollapsed}
                alignSidebarToggleWithHeader
                isLoadingHistory={isLoadingMessages}
                historyError={messagesError}
                onRetryHistory={retryMessages}
                onMainTabChange={handleMainTabChange}
                onOpenProject={openProject}
                t={t}
                initialPermissionMode={defaultPermissionMode}
              />
            </div>
          ) : activeTab === 'all_chats' ? (
            <AllChatsManager
              conversations={[...conversations, ...archivedConversations]}
              onLoadConversation={loadConversationAndActivate}
              onDeleteConversations={handleDeleteConversations}
              onSearchConversations={searchConversations}
              actionError={actionError}
              onRetryAction={() => { void retryAction(); }}
            />
          ) : activeTab === 'workflows' ? (
            <WorkProjection token={token} />
          ) : activeTab === 'library' ? (
            <SkillLibrary resourceClient={desktopChatHost.transport.api} token={token} onMainTabChange={setActiveTab} />
          ) : activeTab === 'skill_studio' ? (
            <SkillManager token={token} onMainTabChange={setActiveTab} user={user} />
          ) : activeTab === 'projects' ? (
            activeProject?.id ? (
              <KnowledgeBase 
                projectId={activeProject.id} 
                onBack={() => handleMainTabChange('projects')} 
              />
            ) : (
              <Projects onOpenProject={(project) => openProject(project.id)} />
            )
          ) : null}
        </div>
        </ErrorBoundary>

      </main>
      <SettingsModal
        isOpen={isSettingsOpen}
        onMenuEnter={cancelAccountMenuClose}
        onMenuLeave={scheduleAccountMenuClose}
        onClose={() => { cancelAccountMenuClose(); setIsSettingsOpen(false); }}
        onNavigateSettings={() => {
          setIsMainSettingsOpen(true);
          setIsSettingsOpen(false);
        }}
        onLogout={handleLogout}
        onPreferencesUpdate={(preferences) => {
          setUser((currentUser: any) => currentUser && { ...currentUser, preferences });
        }}
        user={user}
      />
      <SettingsDialog 
        isOpen={isMainSettingsOpen} 
        onClose={() => setIsMainSettingsOpen(false)} 
        token={token} 
        onProfileUpdate={(updatedUser: any) => setUser(updatedUser)}
        onSignOut={() => {
          setIsMainSettingsOpen(false);
          return handleLogout();
        }}
        onConversationsCleared={async () => {
          await refreshConversations();
          navigate('/');
        }}
        onPermissionModeSaved={setDefaultPermissionMode}
        localMemorySettings={(() => {
          // Same switch, local side: mirror the cloud preference
          // into ~/.ocean/settings.json so local turns follow it.
          const bridge = getWorkspaceHostBridge();
          return bridge?.getLocalMemorySensitiveTopics
            && bridge.setLocalMemorySensitiveTopics
            ? {
                getLocalMemorySensitiveTopics:
                  bridge.getLocalMemorySensitiveTopics,
                setLocalMemorySensitiveTopics:
                  bridge.setLocalMemorySensitiveTopics,
              }
            : undefined;
        })()}
      />
    </div>
  );
}

function App() {
  return (
    <Routes>
      <Route path="/" element={<AppContent />} />
      <Route path="/chat/:id" element={<AppContent />} />
    </Routes>
  );
}

export default App;
