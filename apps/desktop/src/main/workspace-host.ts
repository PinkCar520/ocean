import { app, safeStorage, utilityProcess, type UtilityProcess } from 'electron'
import { developmentProviderEnv } from './development-provider-env'
import { resolve } from 'node:path'
import { readFileSync, renameSync, writeFileSync, rmSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'
import { workspaceHostIdentity } from './workspace-host-identity'
import { machineDisplayName } from './machine-name'
import type { PriceTier } from '@ocean/core'

type Platform = 'darwin' | 'win32' | 'linux'
type HostInfo = { hostId: string; platform: Platform; name: string }
type Health = 'signed-out' | 'starting' | 'online' | 'reconnecting' | 'unauthorized' | 'unavailable'

/** Local chat runs on the Core runtime inside the workspace host process.
 * Provider credentials stay in that process; only these events cross to
 * the renderer. */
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
  /** False for non-git folders, empty repositories, detection failures. */
  git: boolean
  /** Branch checked out in the workspace; null on a detached HEAD. */
  current: string | null
  /** Local branches, current first, the rest in refname order. */
  branches: string[]
}

export type LocalChatEvent =
  | {
      type: 'started'
      model: { id: string; provider: string }
      priceTier: PriceTier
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
  | { type: 'completed'; text: string; model: { id: string; provider: string }; priceTier: PriceTier; usage?: { inputTokens: number; outputTokens?: number } }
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
  /** Explicit model pick for this turn; absent = host routing. */
  modelId?: string
  /** Reasoning-effort pick for this turn; absent = host default. */
  reasoningEffort?: 'low' | 'high' | 'max'
  worktree?: boolean
  /** Branch the session is based on (first turn; host applies it). */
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
  priceTier: PriceTier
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
class GatewayUnavailable extends Error {}

const credentialPattern = /^ocean_wh_[0-9a-f]{64}$/

export class WorkspaceHost {
  private session?: AbortController
  private child?: UtilityProcess
  private childReady = false
  private readyWaiters = new Set<{
    resolve: (child: UtilityProcess) => void
    reject: (error: Error) => void
  }>()
  private setup = Promise.resolve()
  private childExit = Promise.resolve()
  private info?: HostInfo
  private health: Health = 'signed-out'
  private pendingChats = new Map<string, (event: LocalChatEvent) => void>()
  private pendingStatus = new Map<string, {
    resolve: (status: LocalRuntimeStatus) => void
    reject: (error: Error) => void
  }>()
  private pendingBranch = new Map<string, {
    resolve: (result: LocalBranchResult) => void
    reject: (error: Error) => void
  }>()
  private pendingHistory = new Map<string, {
    resolve: (result: LocalHistoryResult) => void
    reject: (error: Error) => void
  }>()
  private pendingSessions = new Map<string, {
    resolve: (result: never) => void
    reject: (error: Error) => void
  }>()
  private pendingWorktrees = new Map<string, {
    resolve: (result: never) => void
    reject: (error: Error) => void
  }>()
  private pendingRewind = new Map<string, {
    resolve: (result: never) => void
    reject: (error: Error) => void
  }>()
  private pendingTrust = new Map<string, {
    resolve: (result: { trusted: boolean; path: string }) => void
    reject: (error: Error) => void
  }>()
  private pendingSkills = new Map<string, {
    resolve: (result: LocalSkillInfo[]) => void
    reject: (error: Error) => void
  }>()
  private pendingSideChats = new Map<string, {
    resolve: (result: never) => void
    reject: (error: Error) => void
  }>()
  private pendingMemorySensitive = new Map<string, {
    resolve: (result: { enabled: boolean }) => void
    reject: (error: Error) => void
  }>()

  constructor(
    private readonly gateway: string,
    private readonly directory: string,
    private readonly entry: string
  ) {}

  status() {
    return { info: this.info, health: this.health }
  }

  /** Wait (bounded) for the host child instead of failing reads
   * issued during startup (docs/specs/session-reliability.md §6):
   * a scan or history read that lands while the host is still
   * starting completes with the real result once it spawns,
   * across a reconnect relaunch. Signed-out rejects at once;
   * stop and timeout reject explicitly, never an empty result. */
  private waitForReady(): Promise<UtilityProcess> {
    if (this.child && this.childReady) return Promise.resolve(this.child)
    if (!this.session) {
      return Promise.reject(new Error(
        'Workspace Host is not running; sign in before reading local sessions.'))
    }
    if (this.health === 'unavailable' || this.health === 'unauthorized') {
      return Promise.reject(new Error(
        'Workspace Host failed to start; retry in a moment.'))
    }
    return new Promise<UtilityProcess>((resolve, reject) => {
      const waiter = {
        resolve: (child: UtilityProcess) => {
          clearTimeout(timer)
          this.readyWaiters.delete(waiter)
          resolve(child)
        },
        reject: (error: Error) => {
          clearTimeout(timer)
          this.readyWaiters.delete(waiter)
          reject(error)
        }
      }
      const timer = setTimeout(() => {
        waiter.reject(new Error(
          'Workspace Host did not finish starting; retry in a moment.'))
      }, 20_000)
      this.readyWaiters.add(waiter)
    })
  }

  private settleReadyWaiters(child: UtilityProcess) {
    for (const waiter of [...this.readyWaiters]) waiter.resolve(child)
  }

  private failReadyWaiters(message: string) {
    for (const waiter of [...this.readyWaiters]) {
      waiter.reject(new Error(message))
    }
  }

  /**
   * Stream one local conversation turn from the host process. Resolves
   * after the terminal completed/error event; rejects only when the
   * request cannot start (host not running, duplicate id).
   */
  localChat(request: LocalChatRequest, onEvent: (event: LocalChatEvent) => void): Promise<void> {
    const child = this.child
    if (!child) throw new Error('Workspace Host is not running; sign in before starting a local chat.')
    if (!this.childReady) throw new Error('Workspace Host is still starting; retry the local chat in a moment.')
    if (this.pendingChats.has(request.requestId)) {
      throw new Error('A local chat request with this id is already in progress.')
    }
    return new Promise<void>((resolve) => {
      this.pendingChats.set(request.requestId, (event) => {
        onEvent(event)
        if (event.type === 'completed' || event.type === 'error') {
          this.pendingChats.delete(request.requestId)
          resolve()
        }
      })
      child.postMessage({ type: 'local-chat', ...request })
    })
  }

  cancelLocalChat(requestId: string) {
    this.child?.postMessage({ type: 'local-chat-cancel', requestId })
  }

  /** Answer one approval ask from the host. No host means no approval. */
  respondLocalApproval(
    requestId: string, approvalId: string, approved: boolean,
    options?: { feedback?: string; mode?: 'manual' | 'auto' | 'bypass'; ruleScope?: 'session' | 'persistent'; inquiryResponse?: unknown }
  ): boolean {
    if (!this.child || !this.childReady) return false
    this.child.postMessage({
      type: 'local-approval-response', requestId, approvalId, approved,
      ...(options?.feedback ? { feedback: options.feedback } : {}),
      ...(options?.mode ? { mode: options.mode } : {}),
      ...(options?.ruleScope ? { ruleScope: options.ruleScope } : {}),
      ...(options?.inquiryResponse ? { inquiryResponse: options.inquiryResponse } : {})
    })
    return true
  }

  /** Real branch of a local workspace, reported by the host process. */
  localBranch(workspacePath: string): Promise<LocalBranchResult> {
    const child = this.child
    if (!child) throw new Error('Workspace Host is not running; sign in before querying a local branch.')
    if (!this.childReady) throw new Error('Workspace Host is still starting; retry in a moment.')
    const requestId = randomUUID()
    return new Promise<LocalBranchResult>((resolve, reject) => {
      this.pendingBranch.set(requestId, { resolve, reject })
      child.postMessage({ type: 'local-branch', requestId, workspacePath })
    })
  }

  /** Managed worktrees of a workspace; removal is manual only. */
  localWorktrees(workspacePath: string): Promise<LocalWorktreeEntry[]> {
    return this.worktreeRequest('local-worktrees', { workspacePath })
  }

  /** Permanent project worktree; never auto-cleaned. */
  createLocalWorktree(
    workspacePath: string, name: string
  ): Promise<LocalWorktreeInfo> {
    return this.worktreeRequest('local-worktree-create', {
      workspacePath, name
    })
  }

  removeLocalWorktree(
    workspacePath: string, name: string, commitFirst?: boolean
  ): Promise<{
    name: string; branch: string | null; committed: boolean; commit?: string
  }> {
    return this.worktreeRequest('local-worktree-remove', {
      workspacePath, name, commitFirst: commitFirst === true
    })
  }

  /** Real local branches for the branch pill (host-side git; git
   * false for non-git folders and detection failures). */
  async listLocalBranches(workspacePath: string): Promise<LocalBranchList> {
    return this.worktreeRequest('local-branches', { workspacePath })
  }

  /** Switch the folder's checkout to the picked branch now (New
   * worktree off); dirty/conflict/missing branch rejects with
   * the reason and changes nothing. */
  async switchLocalBranch(
    workspacePath: string, branch: string
  ): Promise<{ branch: string; switched: boolean }> {
    return this.worktreeRequest('local-branch-switch', { workspacePath, branch })
  }

  /** The managed worktree bound to one session, when it exists. */
  localSessionWorktree(
    workspacePath: string, sessionId: string
  ): Promise<LocalWorktreeEntry | null> {
    return this.worktreeRequest('local-session-worktree', {
      workspacePath, sessionId
    })
  }

  private worktreeRequest<T>(
    type: 'local-worktrees' | 'local-worktree-remove'
      | 'local-worktree-create'
      | 'local-branches' | 'local-session-worktree'
      | 'local-branch-switch',
    fields: {
      workspacePath: string; name?: string;
      commitFirst?: boolean; sessionId?: string; branch?: string
    }
  ): Promise<T> {
    const child = this.child
    if (!child) throw new Error('Workspace Host is not running; sign in before managing worktrees.')
    if (!this.childReady) throw new Error('Workspace Host is still starting; retry in a moment.')
    const requestId = randomUUID()
    return new Promise<T>((resolve, reject) => {
      this.pendingWorktrees.set(requestId, {
        resolve: resolve as (result: never) => void, reject
      })
      child.postMessage({ type, requestId, ...fields })
    })
  }

  /** Turn checkpoint rewind (#5); snapshots stay in the host process. */
  listLocalRewind(
    sessionId: string, workspace: string,
    additionalDirectories?: readonly string[]
  ): Promise<LocalRewindList> {
    return this.rewindRequest('local-rewind-list',
      { sessionId, workspace, additionalDirectories })
  }

  previewLocalRewind(
    sessionId: string, workspace: string,
    target: { turnIndex: number; mode?: 'both' | 'code' | 'conversation' } | { checkpointId: string },
    additionalDirectories?: readonly string[]
  ): Promise<LocalRewindPreview> {
    return this.rewindRequest('local-rewind-preview',
      { sessionId, workspace, ...target, additionalDirectories })
  }

  applyLocalRewind(
    sessionId: string, workspace: string,
    target: { turnIndex: number; mode?: 'both' | 'code' | 'conversation' } | { checkpointId: string },
    additionalDirectories?: readonly string[]
  ): Promise<LocalRewindPreview> {
    return this.rewindRequest('local-rewind-apply',
      { sessionId, workspace, ...target, additionalDirectories })
  }

  private rewindRequest<T>(
    type: 'local-rewind-list' | 'local-rewind-preview' | 'local-rewind-apply',
    fields: {
      sessionId: string; workspace: string
      additionalDirectories?: readonly string[]
      turnIndex?: number; checkpointId?: string
      input?: Record<string, string>
      error?: string
    }
  ): Promise<T> {
    const child = this.child
    if (!child) throw new Error('Workspace Host is not running; sign in before rewinding.')
    if (!this.childReady) throw new Error('Workspace Host is still starting; retry in a moment.')
    const requestId = randomUUID()
    return new Promise<T>((resolve, reject) => {
      this.pendingRewind.set(requestId, {
        resolve: resolve as (result: never) => void, reject
      })
      child.postMessage({ type, requestId, ...fields })
    })
  }

  /** Folder trust check/record for mid-session folder changes. */
  localWorkspaceTrust(
    workspacePath: string, confirm?: boolean
  ): Promise<{ trusted: boolean; path: string }> {
    const child = this.child
    if (!child) throw new Error('Workspace Host is not running; sign in before checking folder trust.')
    if (!this.childReady) throw new Error('Workspace Host is still starting; retry in a moment.')
    const requestId = randomUUID()
    return new Promise((resolve, reject) => {
      this.pendingTrust.set(requestId, { resolve, reject })
      child.postMessage({
        type: 'local-workspace-trust', requestId, workspacePath,
        ...(confirm ? { confirm: true } : {})
      })
    })
  }

  /** Locally discovered skills for the composer menu; host discovery. */
  localSkills(
    workspace?: string, additionalDirectories?: string[]
  ): Promise<LocalSkillInfo[]> {
    const child = this.child
    if (!child) throw new Error('Workspace Host is not running; sign in before listing local skills.')
    if (!this.childReady) throw new Error('Workspace Host is still starting; retry in a moment.')
    const requestId = randomUUID()
    return new Promise<LocalSkillInfo[]>((resolve, reject) => {
      this.pendingSkills.set(requestId, { resolve, reject })
      child.postMessage({
        type: 'local-skills', requestId, workspace, additionalDirectories
      })
    })
  }

  /**
   * Sensitive-topic memory opt-in in the local user settings layer
   * (~/.ocean/settings.json), as local turns read it. Absent enabled
   * reads; a boolean writes and resolves with the effective value,
   * so a managed override surfaces instead of diverging silently
   * from the Memory settings switch.
   */
  localMemorySensitiveTopics(enabled?: boolean): Promise<{ enabled: boolean }> {
    const child = this.child
    if (!child) throw new Error('Workspace Host is not running; sign in before changing local memory settings.')
    if (!this.childReady) throw new Error('Workspace Host is still starting; retry in a moment.')
    const requestId = randomUUID()
    return new Promise<{ enabled: boolean }>((resolve, reject) => {
      this.pendingMemorySensitive.set(requestId, { resolve, reject })
      child.postMessage({
        type: 'local-memory-sensitive-topics', requestId,
        ...(enabled !== undefined ? { enabled } : {})
      })
    })
  }

  /** Stored local turns for reopening a session; local-only.
   * A host that is not ready rejects (docs/specs/session-reliability.md) instead of resolving
   * an empty history the UI would mistake for a new session. */
  async localHistory(
    sessionId: string, workspace?: string
  ): Promise<LocalHistoryResult> {
    const child = await this.waitForReady()
    const requestId = randomUUID()
    return new Promise((resolve, reject) => {
      this.pendingHistory.set(requestId, { resolve, reject })
      child.postMessage({ type: 'local-history', requestId, sessionId, workspace })
    })
  }

  listLocalSessions(): Promise<{
    sessions: LocalSessionSummary[]; unreadableCount: number; sideUnreadableCount?: number; unreadableFiles?: LocalUnreadableFile[]
  }> {
    return this.sessionsRequest('list', {})
  }

  searchLocalSessions(query: string): Promise<{
    hits: LocalSessionSearchHit[]; unreadableCount: number; sideUnreadableCount?: number; unreadableFiles?: LocalUnreadableFile[]; truncated?: boolean
  }> {
    return this.sessionsRequest('search', { query })
  }

  setLocalSessionArchived(id: string, archived: boolean): Promise<boolean> {
    return this.sessionsRequest('archive', { id, archived })
  }

  deleteLocalSession(id: string): Promise<boolean> {
    return this.sessionsRequest('delete', { id })
  }

  clearLocalSession(id: string): Promise<boolean> {
    return this.sessionsRequest('clear', { id })
  }

  renameLocalSession(id: string, title: string): Promise<boolean> {
    return this.sessionsRequest('rename', { id, title })
  }

  setLocalSessionPinned(id: string, pinned: boolean): Promise<boolean> {
    return this.sessionsRequest('pin', { id, pinned })
  }

  exportLocalSession(
    id: string
  ): Promise<{ filename: string; markdown: string }> {
    return this.sessionsRequest('export', { id })
  }

  retryLocalHistorySave(id: string): Promise<boolean> {
    return this.sessionsRequest('retry-save', { id })
  }

  private async sessionsRequest<T>(
    action: 'list' | 'search' | 'archive' | 'delete' | 'rename'
      | 'pin' | 'export' | 'retry-save' | 'clear',
    fields: {
      id?: string; query?: string; archived?: boolean
      pinned?: boolean; title?: string
    }
  ): Promise<T> {
    // Reads wait for startup (§6); writes issued while starting
    // fail visibly instead of executing delayed.
    const child = action === 'list' || action === 'search'
        || action === 'export'
      ? await this.waitForReady()
      : this.child
    if (!child) throw new Error('Workspace Host is not running; sign in before managing local sessions.')
    if (!this.childReady) throw new Error('Workspace Host is still starting; retry in a moment.')
    const requestId = randomUUID()
    return new Promise<T>((resolve, reject) => {
      this.pendingSessions.set(requestId, {
        resolve: resolve as (result: never) => void, reject
      })
      child.postMessage({ type: 'local-sessions', requestId, action, ...fields })
    })
  }

  /** Persisted side chats owned by one main session (DESIGN.md §5.2). */
  localSideChats(parentSessionId: string): Promise<LocalSideChat[]> {
    return this.sideChatRequest('local-side-chats', { parentSessionId })
  }

  deleteLocalSideChat(id: string, parentSessionId: string): Promise<boolean> {
    return this.sideChatRequest('local-side-chat-delete', { id, parentSessionId })
  }

  clearLocalSideChat(id: string, parentSessionId: string): Promise<boolean> {
    return this.sideChatRequest('local-side-chat-clear', { id, parentSessionId })
  }

  updateLocalSideChatDirectories(
    id: string, parentSessionId: string, directories: string[]
  ): Promise<boolean> {
    return this.sideChatRequest('local-side-chat-directories', {
      id, parentSessionId, directories
    })
  }

  private async sideChatRequest<T>(
    type: 'local-side-chats' | 'local-side-chat-delete'
      | 'local-side-chat-clear' | 'local-side-chat-directories',
    fields: { id?: string; parentSessionId: string; directories?: string[] }
  ): Promise<T> {
    const child = await this.waitForReady()
    const requestId = randomUUID()
    return new Promise<T>((resolve, reject) => {
      this.pendingSideChats.set(requestId, {
        resolve: resolve as (result: never) => void, reject
      })
      child.postMessage({ type, requestId, ...fields })
    })
  }

  localStatus(): Promise<LocalRuntimeStatus> {
    const child = this.child
    if (!child) throw new Error('Workspace Host is not running; sign in before querying the local runtime.')
    if (!this.childReady) throw new Error('Workspace Host is still starting; retry in a moment.')
    const requestId = randomUUID()
    return new Promise<LocalRuntimeStatus>((resolve, reject) => {
      this.pendingStatus.set(requestId, { resolve, reject })
      child.postMessage({ type: 'local-status', requestId })
    })
  }

  /** Fail every in-flight local request when the host process goes away,
   * so no renderer turn is left hanging. */
  private failPendingLocal(message: string) {
    for (const [requestId, deliver] of [...this.pendingChats]) {
      this.pendingChats.delete(requestId)
      deliver({ type: 'error', message })
    }
    for (const [requestId, pending] of [...this.pendingStatus]) {
      this.pendingStatus.delete(requestId)
      pending.reject(new Error(message))
    }
    for (const [requestId, pending] of [...this.pendingBranch]) {
      this.pendingBranch.delete(requestId)
      pending.reject(new Error(message))
    }
    for (const [requestId, pending] of [...this.pendingWorktrees]) {
      this.pendingWorktrees.delete(requestId)
      pending.reject(new Error(message))
    }
    for (const [requestId, pending] of [...this.pendingHistory]) {
      this.pendingHistory.delete(requestId)
      pending.reject(new Error(message))
    }
    for (const [requestId, pending] of [...this.pendingSessions]) {
      this.pendingSessions.delete(requestId)
      pending.reject(new Error(message))
    }
    for (const [requestId, pending] of [...this.pendingRewind]) {
      this.pendingRewind.delete(requestId)
      pending.reject(new Error(message))
    }
    for (const [requestId, pending] of [...this.pendingTrust]) {
      this.pendingTrust.delete(requestId)
      pending.reject(new Error(message))
    }
    for (const [requestId, pending] of [...this.pendingSkills]) {
      this.pendingSkills.delete(requestId)
      pending.reject(new Error(message))
    }
    for (const [requestId, pending] of [...this.pendingMemorySensitive]) {
      this.pendingMemorySensitive.delete(requestId)
      pending.reject(new Error(message))
    }
    for (const [requestId, pending] of [...this.pendingSideChats]) {
      this.pendingSideChats.delete(requestId)
      pending.reject(new Error(message))
    }
  }

  stop() {
    this.failReadyWaiters('Workspace Host stopped before it finished starting.')
    this.failPendingLocal('Workspace Host stopped before the local chat completed.')
    this.session?.abort()
    this.session = undefined
    this.info = undefined
    this.health = 'signed-out'
    this.child?.kill()
    return this.childExit
  }

  login(token: string) {
    const previousExit = this.stop()
    const session = new AbortController()
    this.session = session
    this.health = 'starting'
    this.setup = Promise.all([previousExit, this.setup]).then(() => this.connect(token, session.signal)).catch((error: unknown) => {
      if (session.signal.aborted) return
      this.health = 'unavailable'
      this.failReadyWaiters('Workspace Host failed to start.')
      console.error('[Workspace Host] Startup failed:', error instanceof Error ? error.message : 'Unexpected error')
    })
  }

  private async connect(token: string, signal: AbortSignal) {
    for (let delay = 1_000; ; delay = Math.min(delay * 2, 30_000)) {
      try {
        await this.start(token, signal)
        return
      } catch (error) {
        signal.throwIfAborted()
        if (!(error instanceof GatewayUnavailable)) throw error
        this.health = 'reconnecting'
        await wait(delay, undefined, { signal })
      }
    }
  }

  private async start(token: string, signal: AbortSignal) {
    signal.throwIfAborted()
    const platform = process.platform
    if (platform !== 'darwin' && platform !== 'win32' && platform !== 'linux') {
      throw new Error('Unsupported Workspace Host platform')
    }
    if (!(await safeStorage.isAsyncEncryptionAvailable()) ||
        (platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text')) {
      throw new Error('Secure credential storage unavailable')
    }

    signal.throwIfAborted()

    const request = async (endpoint: string, body?: object) => {
      const response = await fetch(`${this.gateway}/api/workspace-hosts/${endpoint}`, {
        method: body ? 'POST' : 'GET',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: body && JSON.stringify(body),
        redirect: 'manual',
        signal: body ? AbortSignal.timeout(15_000) : AbortSignal.any([signal, AbortSignal.timeout(15_000)])
      }).catch(() => { throw new GatewayUnavailable() })
      if (response.status >= 500) throw new GatewayUnavailable()
      if (!response.ok) throw new Error('Workspace Host request failed')
      return response.json()
    }
    const { accountId } = await request('account')
    signal.throwIfAborted()
    if (typeof accountId !== 'string' || !accountId) throw new Error('Invalid Gateway account')
    const { hostId, credentialPath } = workspaceHostIdentity(this.directory, this.gateway, accountId)
    // The system's friendly name verbatim (macOS ComputerName), never
    // the DNS hostname; registered and displayed exactly as reported.
    const name = await machineDisplayName(platform)
    signal.throwIfAborted()
    let credential: string
    let shouldStoreCredential = false
    let registered = false
    try {
      const decrypted = await safeStorage.decryptStringAsync(readFileSync(credentialPath))
      credential = decrypted.result
      shouldStoreCredential = decrypted.shouldReEncrypt
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      const info = { hostId, platform }
      const { success, data } = await request('register', { ...info, name })
      registered = true
      signal.throwIfAborted()
      if (!success || data?.hostId !== hostId || typeof data.credential !== 'string' || !credentialPattern.test(data.credential)) {
        throw new Error('Invalid Workspace Host registration')
      }
      credential = data.credential
      shouldStoreCredential = true
    }
    signal.throwIfAborted()
    if (!credentialPattern.test(credential)) throw new Error('Invalid stored Workspace Host credential')
    if (shouldStoreCredential) {
      const encrypted = await safeStorage.encryptStringAsync(credential)
      signal.throwIfAborted()
      const temporary = `${credentialPath}.${randomUUID()}.tmp`
      try {
        writeFileSync(temporary, encrypted, { mode: 0o600, flag: 'wx' })
        renameSync(temporary, credentialPath)
      } finally {
        rmSync(temporary, { force: true })
      }
    }
    if (!registered) {
      // Existing registration: refresh the stored name from the system
      // friendly name (older registrations carry the DNS hostname).
      // Best-effort — a gateway without the endpoint must not block
      // login; the local display already uses the friendly name.
      await request('name', { hostId, name }).catch(() => undefined)
      signal.throwIfAborted()
    }
    this.info = { hostId, platform, name }
    this.launch(hostId, credential, signal)
  }

  private launch(hostId: string, credential: string, signal: AbortSignal, delay = 1_000) {
    if (signal.aborted) return
    const child = utilityProcess.fork(this.entry, [], {
      cwd: this.directory,
      env: developmentProviderEnv(process.env, app.isPackaged
        ? undefined : resolve(app.getAppPath(), '../../.env')),
      serviceName: 'Ocean Workspace Host',
      stdio: 'ignore'
    })
    this.child = child
    this.childReady = false
    child.once('spawn', () => {
      if (this.child === child) {
        this.childReady = true
        this.settleReadyWaiters(child)
      }
      if (!signal.aborted) child.postMessage({ gateway: this.gateway, hostId, credential })
    })
    child.on('message', (message: unknown) => {
      if (signal.aborted) return
      if (message && typeof message === 'object') {
        const local = message as {
          type?: unknown; requestId?: unknown; event?: LocalChatEvent
          status?: LocalRuntimeStatus; result?: unknown; error?: unknown
          turns?: Array<{ role: 'user' | 'assistant'; content: string }>
          approvalId?: unknown; toolName?: unknown; input?: unknown
          expiresAt?: unknown; planReview?: { text: string; digest: string }
          workspacePath?: unknown; rulePattern?: unknown
          classifierNotice?: unknown
          permissionNotice?: unknown
        }
        if (local.type === 'local-chat-event' && typeof local.requestId === 'string' && local.event) {
          this.pendingChats.get(local.requestId)?.(local.event)
        } else if (local.type === 'local-approval-request' && typeof local.requestId === 'string' &&
            typeof local.approvalId === 'string' && typeof local.toolName === 'string') {
          const deliver = this.pendingChats.get(local.requestId)
          if (deliver) {
            deliver({
              type: 'approval-request',
              approvalId: local.approvalId,
              toolName: local.toolName,
              input: local.input,
              ...(typeof local.expiresAt === 'number'
                ? { expiresAt: local.expiresAt } : {}),
              ...(local.planReview ? { planReview: local.planReview } : {}),
              ...(typeof local.workspacePath === 'string'
                ? { workspacePath: local.workspacePath } : {}),
              ...(typeof local.rulePattern === 'string'
                ? { rulePattern: local.rulePattern } : {}),
              ...(local.classifierNotice === 'timeout'
                || local.classifierNotice === 'unparseable'
                || local.classifierNotice === 'unavailable'
                || local.classifierNotice === 'disabled'
                || local.classifierNotice === 'shadow'
                || local.classifierNotice === 'paused'
                ? { classifierNotice: local.classifierNotice } : {}),
              ...(local.permissionNotice === 'symlink-alias'
                || local.permissionNotice === 'unproven-read-only'
                || local.permissionNotice === 'validation-failed'
                || local.permissionNotice === 'rule-ask'
                || local.permissionNotice === 'restriction-ask'
                ? { permissionNotice: local.permissionNotice } : {})
            })
          } else {
            // Nobody is listening for this run; deny instead of hanging.
            child.postMessage({
              type: 'local-approval-response',
              requestId: local.requestId,
              approvalId: local.approvalId,
              approved: false
            })
          }
        } else if (local.type === 'local-branch-result' && typeof local.requestId === 'string') {
          const pending = this.pendingBranch.get(local.requestId)
          if (pending) {
            this.pendingBranch.delete(local.requestId)
            if (local.result) pending.resolve(local.result as LocalBranchResult)
            else pending.reject(new Error(typeof local.error === 'string' ? local.error : 'Local branch query failed.'))
          }
        } else if ((local.type === 'local-worktrees-result'
            || local.type === 'local-worktree-create-result'
            || local.type === 'local-worktree-remove-result'
            || local.type === 'local-branches-result'
            || local.type === 'local-branch-switch-result'
            || local.type === 'local-session-worktree-result')
            && typeof local.requestId === 'string') {
          const pending = this.pendingWorktrees.get(local.requestId)
          if (pending) {
            this.pendingWorktrees.delete(local.requestId)
            if (local.result !== undefined) pending.resolve(local.result as never)
            else pending.reject(new Error(typeof local.error === 'string' ? local.error : 'Worktree request failed.'))
          }
        } else if (local.type === 'local-history-result' && typeof local.requestId === 'string') {
          const pending = this.pendingHistory.get(local.requestId)
          if (pending) {
            this.pendingHistory.delete(local.requestId)
            const result = local.result as LocalHistoryResult | undefined
            if (result && Array.isArray(result.turns)) pending.resolve(result)
            else pending.reject(new Error(typeof local.error === 'string' ? local.error : 'Local history could not be read.'))
          }
        } else if (local.type === 'local-sessions-result' && typeof local.requestId === 'string') {
          const pending = this.pendingSessions.get(local.requestId)
          if (pending) {
            this.pendingSessions.delete(local.requestId)
            if (local.result !== undefined) pending.resolve(local.result as never)
            else pending.reject(new Error(typeof local.error === 'string' ? local.error : 'Local session request failed.'))
          }
        } else if ((local.type === 'local-side-chats-result'
            || local.type === 'local-side-chat-delete-result'
            || local.type === 'local-side-chat-clear-result'
            || local.type === 'local-side-chat-directories-result')
            && typeof local.requestId === 'string') {
          const pending = this.pendingSideChats.get(local.requestId)
          if (pending) {
            this.pendingSideChats.delete(local.requestId)
            if (local.result !== undefined) pending.resolve(local.result as never)
            else pending.reject(new Error(typeof local.error === 'string' ? local.error : 'Side chat request failed.'))
          }
        } else if (local.type === 'local-rewind-result' && typeof local.requestId === 'string') {
          const pending = this.pendingRewind.get(local.requestId)
          if (pending) {
            this.pendingRewind.delete(local.requestId)
            if (local.result !== undefined) pending.resolve(local.result as never)
            else pending.reject(new Error(typeof local.error === 'string' ? local.error : 'Rewind failed.'))
          }
        } else if (local.type === 'local-workspace-trust-result' && typeof local.requestId === 'string') {
          const pending = this.pendingTrust.get(local.requestId)
          if (pending) {
            this.pendingTrust.delete(local.requestId)
            if (local.result) pending.resolve(local.result as { trusted: boolean; path: string })
            else pending.reject(new Error(typeof local.error === 'string' ? local.error : 'Workspace trust check failed.'))
          }
        } else if (local.type === 'local-skills-result' && typeof local.requestId === 'string') {
          const pending = this.pendingSkills.get(local.requestId)
          if (pending) {
            this.pendingSkills.delete(local.requestId)
            if (Array.isArray(local.result)) pending.resolve(local.result as LocalSkillInfo[])
            else pending.reject(new Error(typeof local.error === 'string' ? local.error : 'Local skills unavailable.'))
          }
        } else if (local.type === 'local-memory-sensitive-topics-result' && typeof local.requestId === 'string') {
          const pending = this.pendingMemorySensitive.get(local.requestId)
          if (pending) {
            this.pendingMemorySensitive.delete(local.requestId)
            const result = local.result as { enabled?: unknown } | undefined
            if (result && typeof result.enabled === 'boolean') {
              pending.resolve({ enabled: result.enabled })
            } else {
              pending.reject(new Error(typeof local.error === 'string' ? local.error : 'Local memory settings unavailable.'))
            }
          }
        } else if (local.type === 'local-status-result' && typeof local.requestId === 'string') {
          const pending = this.pendingStatus.get(local.requestId)
          if (pending) {
            this.pendingStatus.delete(local.requestId)
            if (local.status) pending.resolve(local.status)
            else pending.reject(new Error(typeof local.error === 'string' ? local.error : 'Local runtime unavailable.'))
          }
        }
        return
      }
      const health = message
      if (health === 'online' || health === 'reconnecting' || health === 'unauthorized') {
        this.health = health
      }
      if (health === 'online') delay = 1_000
      if (health === 'unauthorized') child.kill()
    })
    child.on('error', () => {
      if (!signal.aborted) this.health = 'unavailable'
      child.kill()
    })
    this.childExit = new Promise<void>((resolve) => child.once('exit', () => {
      if (this.child === child) {
        this.child = undefined
        this.childReady = false
        this.failPendingLocal('Workspace Host exited before the local chat completed.')
      }
      resolve()
      if (this.health === 'unauthorized') {
        this.failReadyWaiters('Workspace Host failed to start.')
      }
      if (signal.aborted || this.health === 'unauthorized') return
      this.health = 'reconnecting'
      const onAbort = () => clearTimeout(timer)
      const timer = setTimeout(() => {
        signal.removeEventListener('abort', onAbort)
        try {
          this.launch(hostId, credential, signal, Math.min(delay * 2, 30_000))
        } catch {
          this.health = 'unavailable'
        }
      }, delay)
      signal.addEventListener('abort', onAbort, { once: true })
    }))
  }
}
