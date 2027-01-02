import { contextBridge, ipcRenderer } from 'electron'
import { electronAPI } from '@electron-toolkit/preload'

export interface LocalSandboxStatus {
  enabled: boolean
  platform: 'macos' | 'windows' | 'wsl' | 'linux' | 'unknown'
  available: boolean
  reason?: string
}

export interface LocalWorktreeInfo {
  name: string
  path: string
  branch: string
  created: boolean
}

export interface LocalWorktreeEntry {
  name: string
  path: string
  branch: string | null
  dirty: boolean
  /** Directory deleted by hand; cleanup prunes the stale entry. */
  missing: boolean
}

export interface LocalBranchList {
  git: boolean
  current: string | null
  branches: string[]
}

export type LocalChatEvent =
  | {
      type: 'started'
      model: { id: string; provider: string }
      priceTier: 'peak' | 'offPeak'
      classifier: { wired: true; triggered: boolean }
      tools: string[]
      sandbox: LocalSandboxStatus
      permissionMode?: 'manual' | 'auto' | 'bypass'
      worktree?: LocalWorktreeInfo
      delegationError?: string
    }
  | { type: 'text'; delta: string }
  | { type: 'reasoning'; delta: string }
  | {
      type: 'tool'
      name: string
      phase: 'call' | 'result'
      toolCallId?: string
      ok?: boolean
      structuredDiff?: unknown;
      path?: string;
      checkpointId?: string;
      input?: Record<string, string>;
      /** Result phase only: bounded output text for the activity row. */
      output?: string;
      status?: 'success' | 'warning';
      truncated?: boolean;
      error?: string;
    }
  | {
      type: 'approval-request'; approvalId: string; toolName: string; input: unknown
      expiresAt?: number
      planReview?: { text: string; digest: string }
      workspacePath?: string
      rulePattern?: string
      classifierNotice?: 'timeout' | 'unparseable' | 'unavailable'
        | 'disabled' | 'shadow' | 'paused'
      permissionNotice?: 'symlink-alias' | 'unproven-read-only' | 'validation-failed'
        | 'rule-ask' | 'restriction-ask'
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
  | { type: 'completed'; text: string; model: { id: string; provider: string }; priceTier: 'peak' | 'offPeak'; usage?: { inputTokens: number; outputTokens?: number } }
  | { type: 'error'; message: string; referencePath?: string }

export interface LocalAttachment {
  name: string
  mediaType: string
  dataBase64?: string
  referencePath?: string
}

export interface LocalChatRequest {
  requestId: string
  prompt: string
  history?: Array<{ role: 'user' | 'assistant'; content: string }>
  sessionId?: string
  /** Side chat ownership: main session id for a side chat turn. */
  parentSessionId?: string
  /** Absolute path of the bound workspace; enables local tools. */
  workspace?: string
  permissionMode?: 'manual' | 'auto' | 'bypass'
  modelId?: string
  reasoningEffort?: 'low' | 'high' | 'max'
  worktree?: boolean
  branch?: string
  attachments?: LocalAttachment[]
  additionalDirectories?: string[]
  skillName?: string
  webSearch?: boolean
  knowledge?: boolean
  memoryEnabled?: boolean
}

export interface LocalHistoryResult {
  turns: Array<{
    role: 'user' | 'assistant'; content: string;
    skillName?: string; parts?: unknown[]
  }>
  workspacePath: string | null
  exists: boolean
  unreadable?: boolean
  error?: string
  saveError?: string
}

export interface LocalSessionSummary {
  id: string
  title: string
  workspacePath: string | null
  createdAt: string
  updatedAt: string
  messageCount: number
  pinned: boolean
  archivedAt: string | null
}

export interface LocalSessionSearchHit extends LocalSessionSummary {
  snippet: string
  matchIn: 'title' | 'body'
}

/** One unreadable local session file with its reason category
 *  (docs/specs/session-reliability.md §2); retry does not fix it. */
export interface LocalUnreadableFile {
  fileName: string
  reason: 'too-large-or-unsafe' | 'invalid-json'
    | 'invalid-format' | 'invalid-record'
  child: boolean
}

export interface LocalSideChat {
  id: string
  title: string
  messages: Array<{
    role: 'user' | 'assistant'; content: string;
    skillName?: string; parts?: unknown[]
  }>
  saveError?: string
  additionalDirectories: string[]
  createdAt: string
  updatedAt: string
}

export interface LocalSkillInfo {
  name: string
  description: string
  source?: 'plugin' | 'user' | 'project'
}

export interface LocalRuntimeStatus {
  model?: { id: string; provider: string }
  priceTier: 'peak' | 'offPeak'
  classifier: { wired: true; triggered: boolean }
  tools: string[]
  sandbox: LocalSandboxStatus
  delegationError?: string
  error?: string
}

export interface LocalRewindTurn {
  turnIndex: number
  promptPreview: string
  createdAt: string
  workspace: string
  checkpointIds: string[]
  files: string[]
  captureStatus: 'captured' | 'partial' | 'failed'
  captureError?: string
  shellUsed?: boolean
  expired?: boolean
}

export interface LocalRewindList {
  turns: LocalRewindTurn[]
  fork?: { turnIndex: number; retainedTurns: number; at: string }
  limits: {
    maxFileBytes: number
    maxFilesPerChange: number
    maxCheckpointBytes: number
    maxCheckpointsRetained: number
    retentionDays: number
  }
  scopeNote: string
}

export interface LocalRewindPreview {
  restore: string[]
  remove: string[]
  conflicts: string[]
  conflictReasons: Record<string, string>
  skipped: string[]
  failed: Array<{ file: string; reason: string }>
  checkpointIds: string[]
  counts: { restored: number; skipped: number; failed: number }
  warnings: string[]
  scopeNote: string
  mode?: 'both' | 'code' | 'conversation'
  conversationTruncated?: boolean
  retainedTurns?: number
}

export type LocalBranchResult =
  | { status: 'branch'; branch: string; verified: true }
  | { status: 'detached'; branch: null; verified: false }
  | { status: 'not-a-repository'; branch: null; verified: false; reason: string }
  | { status: 'unavailable'; branch: null; verified: false; reason: string }

export type LocalTerminalEvent =
  | { type: 'data'; data: string; generation?: number }
  | { type: 'exit'; exitCode: number | null; signal: string | null; generation?: number }
  | { type: 'error'; message: string; generation?: number }

export interface LocalTerminalSnapshot {
  id: string
  status: 'running' | 'exited'
  shell: string
  cwd: string
  cols: number
  rows: number
  buffer: string
  exitCode: number | null
  signal: string | null
  generation?: number
}

export interface LocalWorkspaceEntry {
  name: string
  path: string
  kind: 'directory' | 'file' | 'symlink' | 'other'
  sizeBytes?: number
  mtimeMs?: number
}

export interface LocalWorkspaceFile {
  path: string
  content: string
  binary: boolean
  sizeBytes: number
  mtimeMs: number
  truncated: boolean
  dataUrl?: string
  mediaType?: string
}

// Custom APIs for renderer
const api = {
  // Read synchronously at preload time (before the document loads) so the
  // renderer's first paint already knows the windowed/fullscreen layout.
  initialWindowState: {
    fullscreen: ipcRenderer.sendSync('is-fullscreen-sync') === true
  },
  createLocalProject: (name: string) => ipcRenderer.invoke('create-local-project', name),
  openFolderPicker: () => ipcRenderer.invoke('open-folder-picker'),
  revealInFinder: (path: string) => ipcRenderer.invoke('reveal-in-finder', path),
  setWorkspaceHostSession: (token: string | null) => ipcRenderer.invoke('workspace-host-session', token),
  getWorkspaceHostInfo: () => ipcRenderer.invoke('workspace-host-info'),
  notifyAttention: (event: {
    kind: 'turn-completed' | 'approval-pending'
    title: string
    body: string
    sessionId: string
  }): Promise<boolean> => ipcRenderer.invoke('attention-notify', event),
  setAttentionBadge: (count: number): Promise<void> =>
    ipcRenderer.invoke('attention-badge', count),
  onOpenSession: (listener: (sessionId: string) => void): (() => void) => {
    const handler = (_event: unknown, sessionId: string) => listener(sessionId)
    ipcRenderer.on('attention-open-session', handler)
    return () => ipcRenderer.removeListener('attention-open-session', handler)
  },
  checkForUpdate: (): Promise<{
    status: 'update' | 'current' | 'unknown'
    currentVersion: string
    latestVersion: string | null
    downloadUrl: string | null
  }> => ipcRenderer.invoke('app-check-update'),
  openExternalUrl: (url: string): Promise<boolean> =>
    ipcRenderer.invoke('app-open-external', url),
  // Local conversation on the Core runtime in the workspace host process.
  // Events stream through onLocalChatEvent; the invoke promise resolves
  // after the terminal event and rejects only if the request cannot start.
  localChat: (request: LocalChatRequest): Promise<void> =>
    ipcRenderer.invoke('workspace-host-local-chat', request),
  cancelLocalChat: (requestId: string): Promise<void> =>
    ipcRenderer.invoke('workspace-host-local-chat-cancel', requestId),
  loadLocalHistory: (
    sessionId: string, workspace?: string
  ): Promise<LocalHistoryResult> =>
    ipcRenderer.invoke('workspace-host-local-history', { sessionId, workspace }),
  listLocalSessions: (): Promise<{
    sessions: LocalSessionSummary[]; unreadableCount: number; sideUnreadableCount?: number; unreadableFiles?: LocalUnreadableFile[]
  }> => ipcRenderer.invoke('workspace-host-local-sessions', { action: 'list' }),
  searchLocalSessions: (query: string): Promise<{
    hits: LocalSessionSearchHit[]; unreadableCount: number; sideUnreadableCount?: number; unreadableFiles?: LocalUnreadableFile[]; truncated?: boolean
  }> => ipcRenderer.invoke('workspace-host-local-sessions', { action: 'search', query }),
  setLocalSessionArchived: (id: string, archived: boolean): Promise<boolean> =>
    ipcRenderer.invoke('workspace-host-local-sessions', { action: 'archive', id, archived }),
  deleteLocalSession: (id: string): Promise<boolean> =>
    ipcRenderer.invoke('workspace-host-local-sessions', { action: 'delete', id }),
  clearLocalSession: (id: string): Promise<boolean> =>
    ipcRenderer.invoke('workspace-host-local-sessions', { action: 'clear', id }),
  renameLocalSession: (id: string, title: string): Promise<boolean> =>
    ipcRenderer.invoke('workspace-host-local-sessions', { action: 'rename', id, title }),
  setLocalSessionPinned: (id: string, pinned: boolean): Promise<boolean> =>
    ipcRenderer.invoke('workspace-host-local-sessions', { action: 'pin', id, pinned }),
  exportLocalSession: (
    id: string
  ): Promise<{ filename: string; markdown: string }> =>
    ipcRenderer.invoke('workspace-host-local-sessions', { action: 'export', id }),
  retryLocalHistorySave: (id: string): Promise<boolean> =>
    ipcRenderer.invoke('workspace-host-local-sessions', { action: 'retry-save', id }),
  // Side chats (DESIGN.md §5.2): persisted local sessions owned by
  // the main session; list/delete/clear go through the host process.
  listLocalSideChats: (parentSessionId: string): Promise<LocalSideChat[]> =>
    ipcRenderer.invoke('workspace-host-local-side-chats', { parentSessionId }),
  deleteLocalSideChat: (id: string, parentSessionId: string): Promise<boolean> =>
    ipcRenderer.invoke('workspace-host-local-side-chat-delete', {
      id, parentSessionId
    }),
  clearLocalSideChat: (id: string, parentSessionId: string): Promise<boolean> =>
    ipcRenderer.invoke('workspace-host-local-side-chat-clear', {
      id, parentSessionId
    }),
  updateLocalSideChatDirectories: (
    id: string, parentSessionId: string, directories: string[]
  ): Promise<boolean> =>
    ipcRenderer.invoke('workspace-host-local-side-chat-directories', {
      id, parentSessionId, directories
    }),
  getLocalRuntimeStatus: (): Promise<LocalRuntimeStatus> =>
    ipcRenderer.invoke('workspace-host-local-status'),
  // Memory settings switch, local side: read/write the sensitive-topic
  // opt-in in ~/.ocean/settings.json (user layer). Writes resolve with
  // the effective value so a managed override is never silent.
  getLocalMemorySensitiveTopics: (): Promise<{ enabled: boolean }> =>
    ipcRenderer.invoke('workspace-host-local-memory-sensitive-topics', {}),
  setLocalMemorySensitiveTopics: (enabled: boolean): Promise<{ enabled: boolean }> =>
    ipcRenderer.invoke('workspace-host-local-memory-sensitive-topics', { enabled }),
  listLocalSkills: (
    workspace?: string, additionalDirectories?: string[]
  ): Promise<LocalSkillInfo[]> =>
    ipcRenderer.invoke('workspace-host-local-skills', {
      workspace, additionalDirectories
    }),
  checkLocalWorkspaceTrust: (
    workspacePath: string, confirm?: boolean
  ): Promise<{ trusted: boolean; path: string }> =>
    ipcRenderer.invoke('workspace-host-local-workspace-trust', {
      workspacePath, confirm
    }),
  // Answer an approval-request event; no answer within the host budget
  // denies the tool call.
  respondLocalApproval: (
    requestId: string,
    approvalId: string,
    approved: boolean,
    options?: { feedback?: string; mode?: 'manual' | 'auto' | 'bypass'; ruleScope?: 'session' | 'persistent'; inquiryResponse?: unknown }
  ): Promise<boolean> =>
    ipcRenderer.invoke('workspace-host-local-approval-response', {
      requestId,
      approvalId,
      approved,
      feedback: options?.feedback,
      mode: options?.mode,
      ruleScope: options?.ruleScope,
      inquiryResponse: options?.inquiryResponse
    }),
  // Turn checkpoint rewind (#5): preview lists restore/remove/conflicts
  // before apply touches any file.
  listLocalRewind: (
    sessionId: string, workspace: string,
    additionalDirectories?: readonly string[]
  ): Promise<LocalRewindList> =>
    ipcRenderer.invoke('workspace-host-local-rewind-list',
      { sessionId, workspace, additionalDirectories }),
  previewLocalRewind: (
    sessionId: string, workspace: string,
    target: { turnIndex: number; mode?: 'both' | 'code' | 'conversation' } | { checkpointId: string },
    additionalDirectories?: readonly string[]
  ): Promise<LocalRewindPreview> =>
    ipcRenderer.invoke('workspace-host-local-rewind-preview',
      { sessionId, workspace, ...target, additionalDirectories }),
  applyLocalRewind: (
    sessionId: string, workspace: string,
    target: { turnIndex: number; mode?: 'both' | 'code' | 'conversation' } | { checkpointId: string },
    additionalDirectories?: readonly string[]
  ): Promise<LocalRewindPreview> =>
    ipcRenderer.invoke('workspace-host-local-rewind-apply',
      { sessionId, workspace, ...target, additionalDirectories }),
  getLocalBranch: (workspacePath: string): Promise<LocalBranchResult> =>
    ipcRenderer.invoke('workspace-host-local-branch', workspacePath),
  listLocalWorktrees: (workspacePath: string): Promise<LocalWorktreeEntry[]> =>
    ipcRenderer.invoke('workspace-host-local-worktrees', workspacePath),
  createLocalWorktree: (
    workspacePath: string, name: string
  ): Promise<LocalWorktreeInfo> =>
    ipcRenderer.invoke('workspace-host-local-worktree-create', {
      workspacePath, name
    }),
  removeLocalWorktree: (
    workspacePath: string, name: string,
    options?: { commitFirst?: boolean }
  ): Promise<{
    name: string; branch: string | null; committed: boolean; commit?: string
  }> =>
    ipcRenderer.invoke('workspace-host-local-worktree-remove', {
      workspacePath, name, commitFirst: options?.commitFirst === true
    }),
  listLocalBranches: (workspacePath: string): Promise<LocalBranchList> =>
    ipcRenderer.invoke('workspace-host-local-branches', workspacePath),
  switchLocalBranch: (
    workspacePath: string, branch: string
  ): Promise<{ branch: string; switched: boolean }> =>
    ipcRenderer.invoke('workspace-host-local-branch-switch', {
      workspacePath, branch
    }),
  getLocalSessionWorktree: (
    workspacePath: string, sessionId: string
  ): Promise<LocalWorktreeEntry | null> =>
    ipcRenderer.invoke('workspace-host-local-session-worktree', {
      workspacePath, sessionId
    }),
  // User terminal (real PTY) + workspace files. Start is
  // idempotent per id: a running shell is reattached, not replaced.
  startLocalTerminal: (request: {
    id: string; workspace: string; cols?: number; rows?: number
  }): Promise<{
    id: string; shell: string; cwd: string; buffer?: string; generation?: number
  }> =>
    ipcRenderer.invoke('local-terminal-start', request),
  writeLocalTerminal: (id: string, data: string): Promise<void> =>
    ipcRenderer.invoke('local-terminal-write', { id, data }),
  resizeLocalTerminal: (id: string, cols: number, rows: number): Promise<void> =>
    ipcRenderer.invoke('local-terminal-resize', { id, cols, rows }),
  interruptLocalTerminal: (id: string): Promise<void> =>
    ipcRenderer.invoke('local-terminal-interrupt', id),
  killLocalTerminal: (id: string): Promise<void> =>
    ipcRenderer.invoke('local-terminal-kill', id),
  snapshotLocalTerminal: (id: string): Promise<LocalTerminalSnapshot | null> =>
    ipcRenderer.invoke('local-terminal-snapshot', id),
  onLocalTerminalEvent: (
    listener: (payload: { id: string; event: LocalTerminalEvent }) => void
  ): (() => void) => {
    const handler = (_event: unknown, payload: { id: string; event: LocalTerminalEvent }) =>
      listener(payload)
    ipcRenderer.on('local-terminal-event', handler)
    return () => ipcRenderer.removeListener('local-terminal-event', handler)
  },
  listLocalFiles: (workspace: string, path: string): Promise<{
    path: string; entries: LocalWorkspaceEntry[]; truncated: boolean
  }> => ipcRenderer.invoke('local-file-list', { workspace, path }),
  searchLocalFiles: (request: {
    id: string; workspace: string; query: string
    respectIgnore: boolean; showDotFiles: boolean
  }): Promise<{
    query: string
    entries: LocalWorkspaceEntry[]
    matchCount: number; truncated: boolean; unreadableDirs: number
  }> => ipcRenderer.invoke('local-file-search', request),
  cancelLocalFileSearch: (id: string): Promise<void> =>
    ipcRenderer.invoke('local-file-search-cancel', id),
  getLocalGitChanges: (
    workspace: string, scope: 'working-tree' | 'branch'
  ): Promise<unknown> =>
    ipcRenderer.invoke('local-git-changes', { workspace, scope }),
  revertLocalGitChange: (request: {
    workspace: string; path: string; previousPath?: string
    group: 'staged' | 'unstaged' | 'untracked'
    permissionMode: 'manual' | 'auto' | 'bypass'; confirmed?: boolean
  }): Promise<{ path: string; group: string }> =>
    ipcRenderer.invoke('local-git-revert', request),
  readLocalFile: (workspace: string, path: string): Promise<LocalWorkspaceFile> =>
    ipcRenderer.invoke('local-file-read', { workspace, path }),
  writeLocalFile: (request: {
    workspace: string; path: string; content: string
    permissionMode: 'manual' | 'auto' | 'bypass'
    confirmed?: boolean; expectedMtimeMs?: number; create?: boolean
  }): Promise<{ path: string; sizeBytes: number; mtimeMs: number }> =>
    ipcRenderer.invoke('local-file-write', request),
  openLocalFileExternal: (workspace: string, path: string): Promise<void> =>
    ipcRenderer.invoke('local-file-open-external', { workspace, path }),
  listLocalExternalEditors: (): Promise<Array<{ id: 'vscode' | 'cursor' | 'zed'; name: string }>> =>
    ipcRenderer.invoke('local-file-list-editors'),
  openLocalFileInEditor: (workspace: string, path: string, editor: 'vscode' | 'cursor' | 'zed'): Promise<void> =>
    ipcRenderer.invoke('local-file-open-editor', { workspace, path, editor }),
  revealLocalFile: (workspace: string, path: string): Promise<void> =>
    ipcRenderer.invoke('local-file-reveal', { workspace, path }),
  // Right-sidebar Browser / iOS Simulator tabs + activity Create PR:
  // real host probes and processes (workspace-surfaces.ts in main).
  getLocalDevServer: (workspace: string): Promise<unknown> =>
    ipcRenderer.invoke('local-dev-server-info', workspace),
  startLocalDevServer: (request: {
    workspace: string
    name?: string
    detectedScript?: string
    permissionMode: 'manual' | 'auto' | 'bypass'; confirmed?: boolean
  }): Promise<unknown> => ipcRenderer.invoke('local-dev-server-start', request),
  saveAllLocalDevServers: (request: {
    workspace: string
    permissionMode: 'manual' | 'auto' | 'bypass'; confirmed?: boolean
  }): Promise<unknown> => ipcRenderer.invoke('local-dev-server-save-all', request),
  stopLocalDevServer: (workspace: string | { workspace: string; name: string }): Promise<unknown> =>
    ipcRenderer.invoke('local-dev-server-stop', workspace),
  restartLocalDevServer: (request: {
    workspace: string
    name?: string
    permissionMode: 'manual' | 'auto' | 'bypass'; confirmed?: boolean
  }): Promise<unknown> =>
    ipcRenderer.invoke('local-dev-server-restart', request),
  getLocalSimulator: (): Promise<unknown> =>
    ipcRenderer.invoke('local-simulator-info'),
  bootLocalSimulator: (udid: string): Promise<unknown> =>
    ipcRenderer.invoke('local-simulator-boot', udid),
  shutdownLocalSimulator: (udid: string): Promise<unknown> =>
    ipcRenderer.invoke('local-simulator-shutdown', udid),
  openLocalSimulatorApp: (): Promise<void> =>
    ipcRenderer.invoke('local-simulator-open-app'),
  screenshotLocalSimulator: (udid: string): Promise<{ dataUrl: string }> =>
    ipcRenderer.invoke('local-simulator-screenshot', udid),
  startLocalSimulatorRecording: (udid: string): Promise<{ path: string }> =>
    ipcRenderer.invoke('local-simulator-record-start', udid),
  stopLocalSimulatorRecording: (): Promise<{ path: string }> =>
    ipcRenderer.invoke('local-simulator-record-stop'),
  eraseLocalSimulator: (udid: string): Promise<unknown> =>
    ipcRenderer.invoke('local-simulator-erase', udid),
  getLocalSimulatorPasteboard: (udid: string): Promise<{ text: string }> =>
    ipcRenderer.invoke('local-simulator-pbpaste', udid),
  setLocalSimulatorPasteboard: (udid: string, text: string): Promise<void> =>
    ipcRenderer.invoke('local-simulator-pbcopy', { udid, text }),
  clearLocalBrowserData: (partition?: string): Promise<void> =>
    ipcRenderer.invoke('local-browser-clear-data', partition),
  openLocalXcode: (): Promise<void> =>
    ipcRenderer.invoke('local-open-xcode'),
  getLocalPrStatus: (workspace: string): Promise<unknown> =>
    ipcRenderer.invoke('local-pr-status', workspace),
  createLocalPr: (request: {
    workspace: string; title: string; body?: string; draft?: boolean
    permissionMode: 'manual' | 'auto' | 'bypass'; confirmed?: boolean
  }): Promise<{ url: string; existing: boolean }> =>
    ipcRenderer.invoke('local-pr-create', request),
  onLocalChatEvent: (
    listener: (payload: { requestId: string; event: LocalChatEvent }) => void
  ): (() => void) => {
    const handler = (_event: unknown, payload: { requestId: string; event: LocalChatEvent }) =>
      listener(payload)
    ipcRenderer.on('workspace-host-local-chat-event', handler)
    return () => ipcRenderer.removeListener('workspace-host-local-chat-event', handler)
  }
}

// Use `contextBridge` APIs to expose Electron APIs to
// renderer only if context isolation is enabled, otherwise
// just add to the DOM global.
if (process.contextIsolated) {
  try {
    contextBridge.exposeInMainWorld('electron', electronAPI)
    contextBridge.exposeInMainWorld('api', api)
  } catch (error) {
    console.error(error)
  }
} else {
  // @ts-ignore (define in dts)
  window.electron = electronAPI
  // @ts-ignore (define in dts)
  window.api = api
}
