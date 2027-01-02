import type {
  FileSearchRequest, FileSearchResult, GitChangeGroup,
  GitChangesScope, GitChangesSnapshot, ReasoningEffort,
} from '@ocean/contracts';
import type { DiffCardData } from './diff-card';
import type { UIInquiryStep } from '../types/ui-protocol';

export type LocalExternalEditorId = 'vscode' | 'cursor' | 'zed';
export interface LocalExternalEditor { id: LocalExternalEditorId; name: string }

/** AskUserQuestion answer payload, as the host receipt validates it. */
export type LocalInquiryResponse =
  | { status: 'answered'; answers: Record<string, string | string[]> }
  | { status: 'dismissed' };

/**
 * Map an AskUserQuestion tool input to InquiryWizardCard steps (same
 * projection the Gateway run-inquiry uses). Returns undefined for any
 * other tool or a malformed input, so the approval card stays the
 * fallback rendering.
 */
export function localInquirySteps(
  toolName: string, input: unknown,
): UIInquiryStep[] | undefined {
  if (toolName !== 'AskUserQuestion' || !input || typeof input !== 'object') {
    return undefined;
  }
  const questions = (input as { questions?: unknown }).questions;
  if (!Array.isArray(questions) || questions.length === 0) return undefined;
  const steps: UIInquiryStep[] = [];
  for (const [index, raw] of questions.entries()) {
    if (!raw || typeof raw !== 'object') return undefined;
    const q = raw as {
      question?: unknown; header?: unknown; multiSelect?: unknown;
      options?: unknown;
    };
    if (typeof q.question !== 'string' || typeof q.header !== 'string'
        || !Array.isArray(q.options) || q.options.length === 0) {
      return undefined;
    }
    const optionDetails: Array<{ label: string; description: string; preview?: string }> = [];
    for (const option of q.options) {
      if (!option || typeof option !== 'object') return undefined;
      const o = option as { label?: unknown; description?: unknown; preview?: unknown };
      if (typeof o.label !== 'string' || typeof o.description !== 'string') {
        return undefined;
      }
      optionDetails.push({
        label: o.label,
        description: o.description,
        ...(typeof o.preview === 'string' ? { preview: o.preview } : {}),
      });
    }
    steps.push({
      id: 'q' + (index + 1),
      header: q.header,
      question: q.question,
      type: q.multiSelect ? 'multi_select' : 'single_select',
      options: optionDetails.map((o) => o.label),
      optionDetails,
    });
  }
  return steps;
}

/**
 * Desktop local session wiring (unified entry phase two): types and pure
 * logic for running a conversation on the local Core runtime through the
 * Desktop bridge, plus the metadata-only audit events reported back to
 * the Gateway incrementally as they happen. Message text and tool input
 * never enter the audit batch.
 */

export interface LocalSandboxStatus {
  enabled: boolean;
  platform: 'macos' | 'windows' | 'wsl' | 'linux' | 'unknown';
  available: boolean;
  reason?: string;
  /** Non-fatal sandbox policy warnings (names only, never values). */
  warnings?: string[];
}

export interface LocalWorktreeInfo {
  name: string;
  path: string;
  branch: string;
  created: boolean;
}

export interface LocalWorktreeEntry {
  name: string;
  path: string;
  branch: string | null;
  dirty: boolean;
  /** Directory deleted by hand; only the stale registration
   * remains. Cleanup prunes that entry, branch retained. */
  missing: boolean;
}

/** Host git truth for the branch pill: real local branches of the
 * bound folder. `git: false` (non-git, empty repo, detection
 * failure) hides the pill; `current: null` is a detached HEAD. */
export interface LocalBranchList {
  git: boolean;
  current: string | null;
  branches: string[];
}

export type LocalClassifierOutcome =
  | 'allow' | 'block' | 'fallback-ask'
  | 'shadow-allow' | 'shadow-block' | 'shadow-fallback';

export type LocalChatEvent =
  | {
      type: 'started';
      model: { id: string; provider: string };
      priceTier: 'peak' | 'offPeak';
      classifier: { wired: true; triggered: boolean };
      tools: string[];
      sandbox: LocalSandboxStatus;
      permissionMode?: 'manual' | 'auto' | 'bypass';
      worktree?: LocalWorktreeInfo;
      /** Subagent load failure: delegate_task absent, cause kept for
       * the warning row and the run audit. Never silent. */
      delegationError?: string;
    }
  | { type: 'text'; delta: string }
  | { type: 'reasoning'; delta: string }
  | {
      type: 'tool';
      name: string;
      phase: 'call' | 'result';
      toolCallId?: string;
      ok?: boolean;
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
      type: 'approval-request'; approvalId: string; toolName: string; input: unknown;
      /** Host auto-denial deadline (epoch ms); absent = no countdown shown. */
      expiresAt?: number;
      /** ExitPlanMode only: host-read plan text for PlanReviewCard. */
      planReview?: { text: string; digest: string };
      workspacePath?: string;
      rulePattern?: string;
      classifierNotice?: LocalClassifierNotice;
      permissionNotice?: LocalPermissionNotice;
    }
  | {
      type: 'classifier';
      record: {
        toolName: string;
        outcome: LocalClassifierOutcome;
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
  | {
      type: 'rewind-warning'; turnIndex: number;
      status: 'partial' | 'failed'; message: string;
    }
  | { type: 'warning'; message: string }
  | { type: 'history-save-error'; sessionId: string; message: string }
  | { type: 'history-saved'; sessionId: string }
  | {
      type: 'completed'; text: string;
      model: { id: string; provider: string };
      priceTier: 'peak' | 'offPeak';
      /** Provider-measured usage (§8); absent = not reported. */
      usage?: { inputTokens: number; outputTokens?: number };
    }
  | { type: 'error'; message: string; referencePath?: string };

export type LocalTerminalEvent =
  | { type: 'data'; data: string; generation?: number }
  | { type: 'exit'; exitCode: number | null; signal: string | null; generation?: number }
  | { type: 'error'; message: string; generation?: number };

/** Host-side view of one PTY session, for reattach after a renderer
 *  reload: the shell and its scrollback survive in the host. */
export interface LocalTerminalSnapshot {
  id: string;
  status: 'running' | 'exited';
  shell: string;
  cwd: string;
  cols: number;
  rows: number;
  buffer: string;
  exitCode: number | null;
  signal: string | null;
  generation?: number;
}

export interface LocalWorkspaceEntry {
  name: string;
  path: string;
  kind: 'directory' | 'file' | 'symlink' | 'other';
  sizeBytes?: number;
  mtimeMs?: number;
}

export interface LocalWorkspaceDirListing {
  path: string;
  entries: LocalWorkspaceEntry[];
  truncated: boolean;
}

export type LocalWorkspaceSearchRequest = FileSearchRequest;
export type LocalWorkspaceSearchResult = FileSearchResult;

export interface LocalWorkspaceFileContent {
  path: string;
  content: string;
  binary: boolean;
  sizeBytes: number;
  mtimeMs: number;
  truncated: boolean;
  /** Image preview payload (data URL) when the file is a previewable
   *  image within the host cap; absent = no image preview available. */
  dataUrl?: string;
  mediaType?: string;
}

/** Entry 7 local attachment: inline bytes (+ / drag-drop, never
 * uploaded) or a workspace-relative @ reference the host reads. */
export interface LocalAttachmentInput {
  name: string;
  mediaType: string;
  dataBase64?: string;
  referencePath?: string;
}

export interface LocalSkillInfo {
  name: string;
  description: string;
  source?: 'plugin' | 'user' | 'project';
}

/**
 * Local side of the Memory settings sensitive-topic switch. The
 * switch is one control with one displayed value — the cloud
 * preference — on Web and Desktop alike; Desktop additionally
 * mirrors that value into the local user settings layer
 * (~/.ocean/settings.json) that local turns read, so flipping the
 * switch governs local and cloud turns identically. Absent on Web,
 * where the switch writes the cloud preference only.
 */
export interface LocalMemorySensitiveTopicsBridge {
  /** Effective local opt-in (user/managed layers, default off). */
  getLocalMemorySensitiveTopics: () => Promise<{ enabled: boolean }>;
  /** Write the user layer; resolves with the effective value, which
   * differs from the request only when a managed layer overrides. */
  setLocalMemorySensitiveTopics: (
    enabled: boolean,
  ) => Promise<{ enabled: boolean }>;
}

/** Local mirror could not be brought in line with the switch value
 * (host unavailable, settings invalid, or managed override). The
 * caller surfaces this; the switch never silently governs only one
 * side. */
export class LocalMemorySyncError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LocalMemorySyncError';
  }
}

async function writeLocalMemorySensitiveTopics(
  bridge: LocalMemorySensitiveTopicsBridge, enabled: boolean,
): Promise<void> {
  let written: { enabled: boolean };
  try {
    written = await bridge.setLocalMemorySensitiveTopics(enabled);
  } catch (error) {
    throw new LocalMemorySyncError(
      error instanceof Error ? error.message : 'Local memory settings unavailable.');
  }
  if (written.enabled !== enabled) {
    throw new LocalMemorySyncError(
      'Local memory settings are overridden by a managed policy.');
  }
}

/**
 * Bring the local mirror in line with the displayed (cloud) switch
 * value when the Memory tab loads on Desktop: a value changed on
 * Web, or hand-edited in settings.json, reconciles to what the
 * switch shows instead of leaving local turns on a different rule.
 * No write when already in line.
 */
export async function syncLocalMemorySensitiveTopics(
  bridge: LocalMemorySensitiveTopicsBridge, enabled: boolean,
): Promise<void> {
  let current: { enabled: boolean };
  try {
    current = await bridge.getLocalMemorySensitiveTopics();
  } catch (error) {
    throw new LocalMemorySyncError(
      error instanceof Error ? error.message : 'Local memory settings unavailable.');
  }
  if (current.enabled !== enabled) {
    await writeLocalMemorySensitiveTopics(bridge, enabled);
  }
}

/**
 * Flip the sensitive-topic switch. Web (no bridge): cloud only.
 * Desktop: local mirror first and verified effective, then cloud —
 * if the local write cannot take effect the cloud preference is
 * left untouched, and if the cloud save fails the local mirror is
 * rolled back, so the two sides never silently diverge.
 */
export async function saveMemorySensitiveTopics(input: {
  bridge?: LocalMemorySensitiveTopicsBridge;
  next: boolean;
  previous: boolean;
  saveCloud: (next: boolean) => Promise<unknown>;
}): Promise<void> {
  const { bridge, next, previous, saveCloud } = input;
  if (!bridge) {
    await saveCloud(next);
    return;
  }
  await writeLocalMemorySensitiveTopics(bridge, next);
  try {
    await saveCloud(next);
  } catch (error) {
    // Best-effort rollback; the next Memory tab load reconciles the
    // mirror to the displayed cloud value either way.
    await bridge.setLocalMemorySensitiveTopics(previous).catch(() => undefined);
    throw error;
  }
}

export type LocalTurnPart =
  | { type: 'text'; text: string }
  | { type: 'reasoning'; text: string }
  | {
      type: 'tool';
      toolCallId: string;
      name: string;
      ok?: boolean;
      input?: Record<string, string>;
      /** Bounded output text the call printed. */
      output?: string;
      status?: 'success' | 'warning';
      truncated?: boolean;
      error?: string;
      structuredDiff?: unknown;
      checkpointId?: string;
    };

export interface LocalHistoryResult {
  turns: LocalTurn[];
  workspacePath: string | null;
  exists: boolean;
  /** Session file exists but could not be read (docs/specs/session-reliability.md): explicit
   * failure with local evidence, never an empty history. */
  unreadable?: boolean;
  error?: string;
  /** Latest turns pending a failed save; banner on every reopen. */
  saveError?: string;
}

export interface LocalSessionSummary {
  id: string;
  title: string;
  workspacePath: string | null;
  createdAt: string;
  updatedAt: string;
  messageCount: number;
  pinned: boolean;
  archivedAt: string | null;
}

export interface LocalSessionSearchHit extends LocalSessionSummary {
  snippet: string;
  matchIn: 'title' | 'body';
}

/** One unreadable local session file with its reason category
 *  (docs/specs/session-reliability.md §2); retry does not fix it,
 *  the banner names the file for manual handling. */
export interface LocalUnreadableFile {
  fileName: string;
  reason: 'too-large-or-unsafe' | 'invalid-json'
    | 'invalid-format' | 'invalid-record';
  child: boolean;
}

export interface LocalSideChatRecord {
  id: string;
  title: string;
  messages: LocalTurn[];
  saveError?: string;
  additionalDirectories: string[];
  createdAt: string;
  updatedAt: string;
}

export interface LocalSessionBridge {
  localChat: (request: {
    requestId: string;
    prompt: string;
    history?: LocalTurn[];
    sessionId?: string;
    /** Side chat ownership (docs/specs/workspace-panels.md): main session id; the
     *  turn persists as the side chat's own local session. */
    parentSessionId?: string;
    workspace?: string;
    permissionMode?: 'manual' | 'auto' | 'bypass';
    /** Explicit model pick for this turn; absent = host routing. */
    modelId?: string;
    /** Reasoning-effort pick for this turn, same values as the cloud
     * request; absent = host default. Applied on DeepSeek turns. */
    reasoningEffort?: ReasoningEffort;
    /** Isolate in a managed git worktree; default off. */
    worktree?: boolean;
    /** Branch the session is based on, first turn only: worktree
     * starts its session branch at this tip; otherwise the checkout
     * already switched at pick time and this is a no-op guard
     * (dirty/conflict refuses explicitly). */
    branch?: string;
    attachments?: LocalAttachmentInput[];
    additionalDirectories?: string[];
    /** Composer skill pick; host activates it on this local turn. */
    skillName?: string;
    /** Composer web-search toggle; controls web tool availability. */
    webSearch?: boolean;
    /** Composer knowledge toggle; registers rag_search locally. */
    knowledge?: boolean;
    /** Per-session memory switch synthesis: explicit false keeps
     * local rag_search documents-only (session off / incognito). */
    memoryEnabled?: boolean;
  }) => Promise<void>;
  /** Locally discovered skills for the composer menu (host discovery,
   * same catalog activate_skill binds to); absent on older hosts. */
  listLocalSkills?: (
    workspace?: string, additionalDirectories?: string[],
  ) => Promise<LocalSkillInfo[]>;
  /** Folder trust for mid-session folder changes (entry 7). */
  checkLocalWorkspaceTrust?: (
    workspacePath: string, confirm?: boolean,
  ) => Promise<{ trusted: boolean; path: string }>;
  /** Native folder picker (entry 7 add/switch folder). */
  pickLocalFolder?: () => Promise<string | null>;
  cancelLocalChat: (requestId: string) => Promise<void>;
  respondLocalApproval: (
    requestId: string, approvalId: string, approved: boolean,
    options?: { feedback?: string; mode?: 'manual' | 'auto' | 'bypass'; ruleScope?: 'session' | 'persistent'; inquiryResponse?: LocalInquiryResponse },
  ) => Promise<boolean>;
  onLocalChatEvent: (
    listener: (payload: { requestId: string; event: LocalChatEvent }) => void,
  ) => () => void;
  /** Host sandbox status before the first turn (issue 6: the Windows
   * no-sandbox bar must be visible before any shell command runs). */
  getLocalRuntimeStatus?: () => Promise<{
    sandbox: LocalSandboxStatus;
    tools?: string[];
    delegationError?: string;
  }>;
  /** Memory settings switch, local mirror (see
   * LocalMemorySensitiveTopicsBridge); absent on older hosts. */
  getLocalMemorySensitiveTopics?:
    LocalMemorySensitiveTopicsBridge['getLocalMemorySensitiveTopics'];
  setLocalMemorySensitiveTopics?:
    LocalMemorySensitiveTopicsBridge['setLocalMemorySensitiveTopics'];
  /** Persisted side chats owned by one main session; absent on
   *  older hosts, where the side chat surface says so. */
  listLocalSideChats?: (
    parentSessionId: string,
  ) => Promise<LocalSideChatRecord[]>;
  deleteLocalSideChat?: (
    id: string, parentSessionId: string,
  ) => Promise<boolean>;
  clearLocalSideChat?: (
    id: string, parentSessionId: string,
  ) => Promise<boolean>;
  /** Clear a local main session's messages, keeping the session,
   *  its workspace attribution and metadata (main /clear — the
   *  same semantics as the side chat clear). Absent on older
   *  hosts, where /clear says so instead of pretending. */
  clearLocalSession?: (id: string) => Promise<boolean>;
  updateLocalSideChatDirectories?: (
    id: string, parentSessionId: string, directories: string[],
  ) => Promise<boolean>;
  /** Stored local turns by session id alone (~/.ocean/sessions);
   * never synced. Rejects on read failure — never an empty fake. */
  loadLocalHistory?: (
    sessionId: string, workspace?: string,
  ) => Promise<LocalHistoryResult>;
  /** Local main-session scan for the sidebar merge (docs/specs/session-reliability.md). */
  listLocalSessions?: () => Promise<{
    sessions: LocalSessionSummary[];
    unreadableCount: number;
    sideUnreadableCount?: number;
    unreadableFiles?: LocalUnreadableFile[];
  }>;
  searchLocalSessions?: (query: string) => Promise<{
    hits: LocalSessionSearchHit[];
    unreadableCount: number;
    sideUnreadableCount?: number;
    unreadableFiles?: LocalUnreadableFile[];
    truncated?: boolean;
  }>;
  setLocalSessionArchived?: (id: string, archived: boolean) => Promise<boolean>;
  deleteLocalSession?: (id: string) => Promise<boolean>;
  renameLocalSession?: (id: string, title: string) => Promise<boolean>;
  setLocalSessionPinned?: (id: string, pinned: boolean) => Promise<boolean>;
  exportLocalSession?: (
    id: string,
  ) => Promise<{ filename: string; markdown: string }>;
  retryLocalHistorySave?: (id: string) => Promise<boolean>;
  /** Turn checkpoint rewind (#5); absent on hosts without rewind. */
  listLocalRewind?: (
    sessionId: string, workspace: string,
    additionalDirectories?: readonly string[],
  ) => Promise<LocalRewindList>;
  previewLocalRewind?: (
    sessionId: string, workspace: string, target: LocalRewindTarget,
    additionalDirectories?: readonly string[],
  ) => Promise<LocalRewindPreview>;
  applyLocalRewind?: (
    sessionId: string, workspace: string, target: LocalRewindTarget,
    additionalDirectories?: readonly string[],
  ) => Promise<LocalRewindPreview>;
  /** User terminal (real PTY in the bound workspace) and workspace
   *  files; absent on hosts without a local terminal (Web/cloud).
   *  Opening the terminal is the user's own action, so start takes
   *  no permission tier: tiers gate agent tool calls, not the
   *  user's shell. Start is idempotent per id — a running PTY is
   *  reattached (buffer returned), an exited one is replaced. */
  startLocalTerminal?: (request: {
    id: string; workspace: string; cols?: number; rows?: number;
  }) => Promise<{
    id: string; shell: string; cwd: string; buffer?: string; generation?: number;
  }>;
  writeLocalTerminal?: (id: string, data: string) => Promise<void>;
  resizeLocalTerminal?: (id: string, cols: number, rows: number) => Promise<void>;
  interruptLocalTerminal?: (id: string) => Promise<void>;
  killLocalTerminal?: (id: string) => Promise<void>;
  snapshotLocalTerminal?: (id: string) => Promise<LocalTerminalSnapshot | null>;
  onLocalTerminalEvent?: (
    listener: (payload: { id: string; event: LocalTerminalEvent }) => void,
  ) => () => void;
  listLocalFiles?: (workspace: string, path: string) => Promise<LocalWorkspaceDirListing>;
  /** Live git changes (Working tree / branch) for the bound local
   *  workspace; absent on Web/cloud, where the cloud endpoint with
   *  the same snapshot shape serves the pane. */
  getLocalGitChanges?: (
    workspace: string, scope: GitChangesScope,
  ) => Promise<GitChangesSnapshot>;
  /** Revert one file in one group after UI confirmation. */
  revertLocalGitChange?: (request: {
    workspace: string; path: string; previousPath?: string;
    group: GitChangeGroup;
    permissionMode: 'manual' | 'auto' | 'bypass'; confirmed?: boolean;
  }) => Promise<{ path: string; group: GitChangeGroup }>;
  /** Host-side full-workspace Files search: only matches return,
   *  never capped by tree listing limits. Cancel by request id. */
  searchLocalFiles?: (request: {
    id: string; workspace: string;
  } & LocalWorkspaceSearchRequest) => Promise<LocalWorkspaceSearchResult>;
  cancelLocalFileSearch?: (id: string) => Promise<void>;
  readLocalFile?: (workspace: string, path: string) => Promise<LocalWorkspaceFileContent>;
  /** Open a workspace file in the OS default application (external
   *  editor association); host confines the path to the workspace.
   *  Absent on Web/cloud, where the Files open menu says so. */
  openLocalFileExternal?: (workspace: string, path: string) => Promise<void>;
  listLocalExternalEditors?: () => Promise<LocalExternalEditor[]>;
  openLocalFileInEditor?: (workspace: string, path: string, editor: LocalExternalEditorId) => Promise<void>;
  /** Reveal a workspace file in the OS file manager. */
  revealLocalFile?: (workspace: string, path: string) => Promise<void>;
  writeLocalFile?: (request: {
    workspace: string; path: string; content: string;
    permissionMode: 'manual' | 'auto' | 'bypass';
    confirmed?: boolean; expectedMtimeMs?: number;
    /** Create-only write: fails when the file already exists, so a
     *  template never clobbers user content. Parent directories are
     *  created inside the workspace. */
    create?: boolean;
  }) => Promise<{ path: string; sizeBytes: number; mtimeMs: number }>;
  /** Manual worktree cleanup; absent on hosts without worktree support.
   * commitFirst commits dirty changes to the worktree branch before
   * removing the directory (branch retained either way). */
  listLocalWorktrees?: (workspacePath: string) => Promise<LocalWorktreeEntry[]>;
  removeLocalWorktree?: (
    workspacePath: string, name: string,
    options?: { commitFirst?: boolean },
  ) => Promise<{
    name: string; branch: string | null; committed: boolean; commit?: string;
  }>;
  /** Real local branches for the branch pill: host-side git, `git:
   * false` for non-git folders and detection failures. Absent on
   * Web / older hosts, where the pill never shows. */
  listLocalBranches?: (workspacePath: string) => Promise<LocalBranchList>;
  /** Switch the bound folder's checkout to the picked branch right
   * away (New worktree off): host-side git, dirty/conflict/missing
   * branch rejects with the reason and changes nothing. Absent on
   * Web / older hosts. */
  switchLocalBranch?: (
    workspacePath: string, branch: string,
  ) => Promise<{ branch: string; switched: boolean }>;
  /** The managed worktree bound to one session, when it exists;
   * restores locked isolation + branch identifier on reopen. */
  getLocalSessionWorktree?: (
    workspacePath: string, sessionId: string,
  ) => Promise<LocalWorktreeEntry | null>;
  /** Browser tab dev server (host probe + owned process); absent on
   * Web / older hosts, where the tab says so instead of pretending. */
  getLocalDevServer?: (workspace: string) => Promise<LocalDevServerInfo>;
  startLocalDevServer?: (request: {
    workspace: string;
    name?: string
    detectedScript?: string;
    permissionMode: 'manual' | 'auto' | 'bypass';
    confirmed?: boolean;
  }) => Promise<LocalDevServerInfo>;
  saveAllLocalDevServers?: (request: {
    workspace: string
    permissionMode: 'manual' | 'auto' | 'bypass'; confirmed?: boolean
  }) => Promise<LocalDevServerInfo>;
  stopLocalDevServer?: (workspace: string | { workspace: string; name: string }) => Promise<LocalDevServerInfo>;
  restartLocalDevServer?: (request: {
    workspace: string;
    name?: string;
    permissionMode: 'manual' | 'auto' | 'bypass';
    confirmed?: boolean;
  }) => Promise<LocalDevServerInfo>;
  /** iOS Simulator tab (`xcrun simctl` on the host); absent on Web /
   * older hosts. Non-macOS hosts report the reason, never a fake
   * embedded simulator. */
  getLocalSimulator?: () => Promise<LocalSimulatorInfo>;
  bootLocalSimulator?: (udid: string) => Promise<LocalSimulatorInfo>;
  shutdownLocalSimulator?: (udid: string) => Promise<LocalSimulatorInfo>;
  openLocalSimulatorApp?: () => Promise<void>;
  screenshotLocalSimulator?: (udid: string) => Promise<{ dataUrl: string }>;
  startLocalSimulatorRecording?: (udid: string) => Promise<{ path: string }>;
  stopLocalSimulatorRecording?: () => Promise<{ path: string }>;
  eraseLocalSimulator?: (udid: string) => Promise<LocalSimulatorInfo>;
  getLocalSimulatorPasteboard?: (udid: string) => Promise<{ text: string }>;
  setLocalSimulatorPasteboard?: (udid: string, text: string) => Promise<void>;
  /** Activity panel Create PR: host git remote + the user's own `gh`
   * login. Status names the missing link instead of a dead button. */
  /** Clear one Browser tab guest partition (cookie tier); the host
   *  allowlists the Ocean browser partitions. No argument clears the
   *  persistent partition. */
  clearLocalBrowserData?: (partition?: string) => Promise<void>;
  openLocalXcode?: () => Promise<void>;
  getLocalPrStatus?: (workspace: string) => Promise<LocalPrStatus>;
  createLocalPr?: (request: {
    workspace: string;
    title: string;
    body?: string;
    draft?: boolean;
    permissionMode: 'manual' | 'auto' | 'bypass';
    confirmed?: boolean;
  }) => Promise<{ url: string; existing: boolean }>;
}

export interface LocalDevServerCandidate {
  port: number;
  url: string;
  source: 'config' | 'probe';
  reachable: boolean;
}

export interface LocalDevServerInfo {
  detected?: Array<{ script: string; command: string; framework: string | null; port: number | null }>;
  workspace: string;
  script: string | null;
  command: string | null;
  /** .ocean/launch.json problem, stated instead of silently
   *  ignoring the file the Edit configuration menu opens. */
  configError?: string | null;
  candidates: LocalDevServerCandidate[];
  servers?: Array<{
    name: string;
    port?: number;
    running: LocalDevServerInfo['running'];
    failure?: {
      exitCode: number | null;
      outputTail: string;
      portOwner?: { processName: string; pid: number };
    };
  }>;
  running: {
    pid: number;
    script: string;
    command: string;
    url: string | null;
    startedAt: number;
    outputTail: string;
    ready?: boolean;
  } | null;
}

export interface LocalSimulatorDevice {
  udid: string;
  name: string;
  state: string;
  runtime: string;
  isAvailable: boolean;
}

export interface LocalSimulatorInfo {
  platform: string;
  available: boolean;
  reason?: 'not-macos' | 'xcode-missing' | 'simctl-failed';
  detail?: string;
  xcodeVersion?: string;
  devices: LocalSimulatorDevice[];
}

export interface LocalPrStatus {
  available: boolean;
  reason?:
    | 'not-git' | 'no-remote' | 'detached-head' | 'gh-missing'
    | 'gh-unauthenticated' | 'dirty' | 'default-branch';
  branch: string | null;
  defaultBranch: string | null;
  remote: string | null;
  dirtyCount: number;
  ghAvailable: boolean;
  ghAuthenticated: boolean;
  existingPrUrl: string | null;
}

export interface LocalToolActivity {
  toolCallId: string;
  name: string;
  ok?: boolean;
  path?: string;
  input?: Record<string, string>;
  /** Bounded output text the call printed; the row's output block. */
  output?: string;
  status?: 'success' | 'warning';
  truncated?: boolean;
  error?: string;
  card?: DiffCardData;
  /** Write-tool checkpoint id; the diff-card revert target. */
  checkpointId?: string;
}

export type LocalRewindMode = 'both' | 'code' | 'conversation';

export type LocalRewindTarget =
  | { turnIndex: number; mode?: LocalRewindMode }
  | { checkpointId: string };

export interface LocalRewindTurn {
  turnIndex: number;
  promptPreview: string;
  createdAt: string;
  workspace: string;
  checkpointIds: string[];
  files: string[];
  captureStatus: 'captured' | 'partial' | 'failed';
  captureError?: string;
  shellUsed?: boolean;
  expired?: boolean;
}

export interface LocalRewindFork {
  turnIndex: number;
  retainedTurns: number;
  at: string;
}

export interface LocalRewindList {
  turns: LocalRewindTurn[];
  fork?: LocalRewindFork;
  limits: {
    maxFileBytes: number;
    maxFilesPerChange: number;
    maxCheckpointBytes: number;
    maxCheckpointsRetained: number;
    retentionDays: number;
  };
  scopeNote: string;
}

export interface LocalRewindPreview {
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
  mode?: LocalRewindMode;
  conversationTruncated?: boolean;
  retainedTurns?: number;
}

export type LocalClassifierNotice =
  | 'timeout' | 'unparseable' | 'unavailable' | 'disabled' | 'shadow' | 'paused';

/** Path-check reason on an approval ask (docs/specs/permissions-and-approval.md). */
export type LocalPermissionNotice =
  | 'symlink-alias' | 'unproven-read-only' | 'validation-failed'
  | 'rule-ask' | 'restriction-ask';

export interface LocalApprovalAsk {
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

/** Host approval budget; mirrors DESKTOP_LOCAL_APPROVAL_TIMEOUT_MS. */
export const LOCAL_APPROVAL_TIMEOUT_MS = 300_000;

/** One entry of the live turn's timeline. Text and reasoning deltas that
 *  arrive back to back join the open segment; a tool call closes it. */
export type LocalRunSegment =
  | { type: 'reasoning'; text: string }
  | { type: 'text'; text: string }
  | { type: 'tool'; toolCallId: string };

export interface LocalRunState {
  status: 'idle' | 'running' | 'completed' | 'error';
  text: string;
  /** The model's reasoning for this turn, as it streams. Shown while the
   *  run is live and rebuilt from the stored record after a reload, so the
   *  two views never disagree. */
  reasoning: string;
  /** Timeline of the turn, in the order it happened. */
  segments: LocalRunSegment[];
  model?: { id: string; provider: string };
  priceTier?: 'peak' | 'offPeak';
  /** Measured usage of the completed turn's latest model request. */
  usage?: { inputTokens: number; outputTokens?: number };
  permissionMode?: 'manual' | 'auto' | 'bypass';
  worktree?: LocalWorktreeInfo;
  sandbox?: LocalSandboxStatus;
  tools: LocalToolActivity[];
  approvals: LocalApprovalAsk[];
  /** Non-blocking checkpoint capture warnings for the current turn. */
  rewindWarnings: Array<{
    turnIndex: number; status: 'partial' | 'failed'; message: string;
  }>;
  /** Non-blocking host warnings for the current turn. */
  warnings: string[];
  error?: string;
}

export const initialLocalRunState: LocalRunState = {
  status: 'idle', text: '', reasoning: '', segments: [], tools: [], approvals: [],
  rewindWarnings: [], warnings: [],
};

function appendSegment(
  segments: LocalRunSegment[], next: LocalRunSegment,
): LocalRunSegment[] {
  const last = segments[segments.length - 1];
  if (next.type !== 'tool' && last && last.type === next.type) {
    return [...segments.slice(0, -1), { ...last, text: last.text + next.text }];
  }
  return [...segments, next];
}

/** Fold one host event into panel state. Pure; approvals stay pending
 * until the user answers (the host denies on timeout). */
export function applyLocalEvent(state: LocalRunState, event: LocalChatEvent): LocalRunState {
  switch (event.type) {
    case 'started':
      return {
        ...initialLocalRunState, status: 'running',
        model: event.model, priceTier: event.priceTier,
        permissionMode: event.permissionMode, sandbox: event.sandbox,
        worktree: event.worktree,
      };
    case 'text':
      return {
        ...state,
        text: state.text + event.delta,
        segments: appendSegment(state.segments, { type: 'text', text: event.delta }),
      };
    case 'reasoning':
      return {
        ...state,
        reasoning: state.reasoning + event.delta,
        segments: appendSegment(state.segments, { type: 'reasoning', text: event.delta }),
      };
    case 'tool': {
      if (event.phase === 'call') {
        const toolCallId = event.toolCallId ?? `${event.name}-${state.tools.length}`;
        return {
          ...state,
          segments: appendSegment(state.segments, { type: 'tool', toolCallId }),
          tools: [...state.tools, {
            toolCallId,
            name: event.name, input: event.input,
            path: event.input?.path ?? event.input?.file_path,
          }],
        };
      }
      const card = diffCardFromStructuredDiff(event.path, event.structuredDiff);
      let matched = false;
      const tools = state.tools.map((tool) => {
        if (!matched && tool.ok === undefined
          && (event.toolCallId ? tool.toolCallId === event.toolCallId : tool.name === event.name)) {
          matched = true;
          return {
            ...tool, ok: event.ok === true, path: event.path ?? tool.path,
            card: card ?? undefined, checkpointId: event.checkpointId,
            output: event.output,
            status: event.status, truncated: event.truncated,
            error: event.error,
          };
        }
        return tool;
      });
      return { ...state, tools: matched ? tools : [...tools, {
        toolCallId: event.toolCallId ?? `${event.name}-${tools.length}`,
        name: event.name, ok: event.ok === true, path: event.path,
        card: card ?? undefined, checkpointId: event.checkpointId,
        output: event.output,
        status: event.status, truncated: event.truncated,
        error: event.error,
      }] };
    }
    case 'approval-request':
      return { ...state, approvals: [...state.approvals, {
        approvalId: event.approvalId, toolName: event.toolName, input: event.input,
        expiresAt: event.expiresAt, planReview: event.planReview,
        workspacePath: event.workspacePath, rulePattern: event.rulePattern,
        classifierNotice: event.classifierNotice,
        permissionNotice: event.permissionNotice,
      }] };
    case 'classifier':
      // Verdicts reach the audit batch through localAuditEvent; run
      // state keeps no second copy nobody renders.
      return state;
    case 'rewind-warning': {
      // One banner per turn: a later warning for the same turn updates
      // its status in place instead of stacking another banner.
      const existing = state.rewindWarnings
        .findIndex(warning => warning.turnIndex === event.turnIndex);
      const entry = {
        turnIndex: event.turnIndex, status: event.status,
        message: event.message,
      };
      return { ...state, rewindWarnings: existing >= 0
        ? state.rewindWarnings.map((warning, index) =>
          index === existing ? entry : warning)
        : [...state.rewindWarnings, entry] };
    }
    case 'warning':
      return { ...state, warnings: [...state.warnings, event.message] };
    case 'history-save-error':
    case 'history-saved':
      // Session-level save outcome; the hook banners it (docs/specs/session-reliability.md).
      return state;
    case 'completed':
      return { ...state, status: 'completed', text: event.text || state.text,
        model: event.model, priceTier: event.priceTier, approvals: [],
        ...(event.usage ? { usage: event.usage } : {}) };
    case 'error':
      return { ...state, status: 'error', error: event.message, approvals: [] };
  }
}

export function answerApproval(state: LocalRunState, approvalId: string): LocalRunState {
  return { ...state, approvals: state.approvals.filter((a) => a.approvalId !== approvalId) };
}

interface StructuredDiffRow {
  kind: 'context' | 'addition' | 'deletion';
  oldLine?: number;
  newLine?: number;
  text: string;
}

/** Local write-tool structured diff rows to the shared diff-card shape.
 * No diffId (no Gateway review record); revert rides the checkpoint id
 * carried beside the card, not the card data itself. */
export function diffCardFromStructuredDiff(
  path: string | undefined, structuredDiff: unknown,
): DiffCardData | null {
  if (!structuredDiff || typeof structuredDiff !== 'object') return null;
  const diff = structuredDiff as {
    status?: unknown; rows?: unknown; added?: unknown; removed?: unknown; omitted?: unknown;
  };
  if (diff.status !== 'ready' || !Array.isArray(diff.rows)) return null;
  const rows = diff.rows.filter((row): row is StructuredDiffRow => {
    if (!row || typeof row !== 'object') return false;
    const r = row as Record<string, unknown>;
    return (r.kind === 'context' || r.kind === 'addition' || r.kind === 'deletion')
      && typeof r.text === 'string';
  });
  const additions = typeof diff.added === 'number' ? diff.added
    : rows.filter((r) => r.kind === 'addition').length;
  const deletions = typeof diff.removed === 'number' ? diff.removed
    : rows.filter((r) => r.kind === 'deletion').length;
  return {
    files: [{
      path: path && path.length > 0 ? path : 'local file',
      status: 'modified',
      additions,
      deletions,
      hunks: rows.length > 0 ? [{
        header: '',
        lines: rows.map((row) => ({
          lineNumber: row.newLine ?? row.oldLine ?? 0,
          ...(row.oldLine !== undefined ? { oldLineNumber: row.oldLine } : {}),
          ...(row.newLine !== undefined ? { newLineNumber: row.newLine } : {}),
          type: row.kind,
          content: row.text,
        })),
      }] : [],
      truncated: typeof diff.omitted === 'number' && diff.omitted > 0,
    }],
    totalAdditions: additions,
    totalDeletions: deletions,
    truncated: typeof diff.omitted === 'number' && diff.omitted > 0,
  } as DiffCardData;
}

export interface LocalAuditEvent {
  kind: 'run-started' | 'tool' | 'classifier' | 'approval' | 'run-completed' | 'run-error';
  [key: string]: unknown;
}

/** One host event to its audit form, or undefined when not auditable.
 * Whitelist by construction: prompt, reply text, tool input and file
 * paths never leave Desktop. */
export function localAuditEvent(event: LocalChatEvent): LocalAuditEvent | undefined {
  if (event.type === 'started') {
    return { kind: 'run-started', model: event.model.id,
      priceTier: event.priceTier, permissionMode: event.permissionMode,
      sandboxAvailable: event.sandbox.available, toolCount: event.tools.length,
      delegateTask: event.tools.includes('delegate_task'),
      ...(event.delegationError
        ? { delegationError: event.delegationError.slice(0, 500) } : {}),
      worktree: event.worktree !== undefined };
  }
  if (event.type === 'tool' && event.phase === 'result') {
    return { kind: 'tool', toolName: event.name, ok: event.ok === true };
  }
  if (event.type === 'classifier') {
    const r = event.record;
    return { kind: 'classifier', toolName: r.toolName, outcome: r.outcome,
      reason: r.reason.slice(0, 500), model: r.model, latencyMs: r.latencyMs,
      stage: r.stage, paused: r.paused,
      consecutiveBlocks: r.consecutiveBlocks, totalBlocks: r.totalBlocks,
      consecutiveNoVerdict: r.consecutiveNoVerdict };
  }
  if (event.type === 'completed') {
    return { kind: 'run-completed', model: event.model.id, priceTier: event.priceTier };
  }
  if (event.type === 'error') return { kind: 'run-error' };
  return undefined;
}

/** Host events to the Gateway audit batch (single-shot form). */
export function localAuditEvents(
  events: LocalChatEvent[],
  approvalAnswers: Array<{ toolName: string; approved: boolean;
    ruleScope?: 'session' | 'persistent'; feedbackPresent?: boolean }>,
): LocalAuditEvent[] {
  const batch: LocalAuditEvent[] = [];
  for (const event of events) {
    const audit = localAuditEvent(event);
    if (audit) batch.push(audit);
  }
  for (const answer of approvalAnswers) {
    batch.push({ kind: 'approval', toolName: answer.toolName, approved: answer.approved,
      ruleScope: answer.ruleScope, feedbackPresent: answer.feedbackPresent === true });
  }
  return batch.slice(0, 100);
}

export interface LocalAuditBatch {
  spaceId: string;
  sessionId: string | null;
  runId: string;
  events: LocalAuditEvent[];
}

export interface LocalAuditStorage {
  read(): LocalAuditBatch[];
  write(batches: LocalAuditBatch[]): void;
}

const MAX_PENDING_AUDIT_EVENTS = 500;

/**
 * Incremental audit reporter (parity batch A): events are posted as
 * they arrive instead of in one batch at run end, so closing the app
 * mid-run no longer loses the whole batch. Failed posts stay queued
 * (persisted via storage when provided) and retry on the next enqueue
 * or flush. Audit failure never blocks the local run.
 */
export class LocalAuditReporter {
  private pending: LocalAuditBatch[];
  private flushing = false;

  constructor(
    private readonly post: (batch: LocalAuditBatch) => Promise<unknown>,
    private readonly storage?: LocalAuditStorage,
  ) {
    this.pending = storage?.read() ?? [];
  }

  enqueue(batch: LocalAuditBatch): void {
    if (batch.events.length === 0) return;
    const last = this.pending[this.pending.length - 1];
    if (last && last.runId === batch.runId && last.spaceId === batch.spaceId
        && last.sessionId === batch.sessionId && last.events.length < 100) {
      const room = 100 - last.events.length;
      last.events.push(...batch.events.slice(0, room));
      const rest = batch.events.slice(room);
      if (rest.length > 0) this.pending.push({ ...batch, events: rest });
    } else {
      for (let i = 0; i < batch.events.length; i += 100) {
        this.pending.push({ ...batch, events: batch.events.slice(i, i + 100) });
      }
    }
    // Bound the queue: drop oldest events beyond the cap.
    let total = this.pending.reduce((sum, b) => sum + b.events.length, 0);
    while (total > MAX_PENDING_AUDIT_EVENTS && this.pending.length > 0) {
      total -= this.pending[0].events.length;
      this.pending.shift();
    }
    this.persist();
    void this.flush();
  }

  async flush(): Promise<void> {
    if (this.flushing) return;
    this.flushing = true;
    try {
      while (this.pending.length > 0) {
        const batch = this.pending[0];
        try {
          await this.post(batch);
        } catch {
          return; // stays queued; next enqueue/flush retries
        }
        this.pending.shift();
        this.persist();
      }
    } finally {
      this.flushing = false;
    }
  }

  get pendingCount(): number {
    return this.pending.reduce((sum, b) => sum + b.events.length, 0);
  }

  private persist(): void {
    try { this.storage?.write(this.pending); } catch { /* session-only queue */ }
  }
}

export const LOCAL_AUDIT_PENDING_KEY = 'ocean.local-audit-pending.v1';

/** localStorage-backed pending queue for the Desktop renderer. */
export function localAuditStorage(): LocalAuditStorage | undefined {
  try {
    if (typeof localStorage === 'undefined') return undefined;
    return {
      read() {
        try {
          const parsed = JSON.parse(localStorage.getItem(LOCAL_AUDIT_PENDING_KEY) ?? '[]');
          return Array.isArray(parsed) ? parsed.filter(
            (b) => b && typeof b.runId === 'string' && Array.isArray(b.events)) : [];
        } catch { return []; }
      },
      write(batches) {
        try {
          if (batches.length === 0) localStorage.removeItem(LOCAL_AUDIT_PENDING_KEY);
          else localStorage.setItem(LOCAL_AUDIT_PENDING_KEY, JSON.stringify(batches));
        } catch { /* storage unavailable */ }
      },
    };
  } catch {
    return undefined;
  }
}

export const LOCAL_AUDIT_PATH = '/api/audit/local-run';

/**
 * Session environment (parity batch B): chosen before the first message
 * of a new conversation and sticky for that session, mirroring Claude
 * Desktop's Local/Cloud choice. Switching environment means a new
 * conversation; a session never migrates mid-flight. The choice is a
 * Desktop-renderer record only — local turns and history never sync to
 * the Gateway, so the server neither knows nor needs it.
 */
export type SessionEnvironment = 'local' | 'cloud';

/** New-draft default (Williams, 2026-12-28): Desktop (local bridge
 * present) starts local so folder/branch pickers are immediately
 * usable; Web has no local bridge and stays cloud. The previous
 * session's choice never carries over. */
export function defaultDraftEnvironment(
  hasLocalBridge: boolean,
): SessionEnvironment {
  return hasLocalBridge ? 'local' : 'cloud';
}

export const SESSION_ENVIRONMENT_KEY = 'ocean_session_environments.v1';

export function parseSessionEnvironments(
  raw: string | null,
): Record<string, SessionEnvironment> {
  try {
    const parsed = JSON.parse(raw ?? '{}') as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const result: Record<string, SessionEnvironment> = {};
    for (const [id, env] of Object.entries(parsed)) {
      if (env === 'local' || env === 'cloud') result[id] = env;
    }
    return result;
  } catch {
    return {};
  }
}

export function loadSessionEnvironments(): Record<string, SessionEnvironment> {
  try {
    if (typeof localStorage === 'undefined') return {};
    return parseSessionEnvironments(localStorage.getItem(SESSION_ENVIRONMENT_KEY));
  } catch {
    return {};
  }
}

export function recordSessionEnvironment(
  sessionId: string, environment: SessionEnvironment,
): void {
  try {
    if (typeof localStorage === 'undefined') return;
    const all = loadSessionEnvironments();
    all[sessionId] = environment;
    localStorage.setItem(SESSION_ENVIRONMENT_KEY, JSON.stringify(all));
  } catch { /* storage unavailable; environment stays session-scoped */ }
}

export interface LocalTurn {
  role: 'user' | 'assistant';
  content: string;
  skillName?: string;
  /** Ordered display parts when the stored turn carries tool
   *  activity (docs/specs/session-reliability.md §5); absent on plain turns. */
  parts?: LocalTurnPart[];
}

/** One message in the shared ChatSession message model. Local turns use
 * the exact same shape as Gateway turns — one model, no parallel panel
 * transcript. */
export interface LocalFlowMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  parts: Array<Record<string, unknown>>;
  /** Fork divider after a rewind truncation (#5), not a real turn. */
  forkMarker?: { turnIndex: number };
  experimental_attachments?: Array<{
    name: string; contentType: string; url?: string;
  }>;
}

export function localTurnsToMessages(
  sessionId: string, turns: readonly LocalTurn[],
): LocalFlowMessage[] {
  return turns.map((turn, index) => ({
    id: `local-${sessionId}-${index}`,
    role: turn.role,
    content: turn.content,
    parts: [
      ...(turn.skillName
        ? [{ type: 'skill', name: turn.skillName, provider: 'ocean' }]
        : []),
      ...(turn.parts?.length
        ? turn.parts.map((part) => part.type === 'tool'
            ? {
                type: 'tool-invocation',
                toolCallId: part.toolCallId,
                toolName: part.name,
                state: part.ok === undefined ? 'input-available'
                  : part.ok ? 'output-available' : 'output-error',
                input: part.input ?? {},
                ...(part.ok !== undefined
                  ? {
                      output: {
                        ...(part.error ? { error: part.error } : {}),
                        ...(part.output ? { output: part.output } : {}),
                        ...(part.status ? { status: part.status } : {}),
                        ...(part.truncated ? { truncated: true } : {}),
                        ...(diffCardFromStructuredDiff(
                            part.input?.path ?? part.input?.file_path,
                            part.structuredDiff)
                          ? { diff: diffCardFromStructuredDiff(
                              part.input?.path ?? part.input?.file_path,
                              part.structuredDiff) }
                          : { ok: part.ok }),
                        ...(part.checkpointId
                          ? { checkpointId: part.checkpointId } : {}),
                      },
                    }
                  : {}),
              }
            : { type: part.type, text: part.text })
        : [{ type: 'text', text: turn.content }]),
    ],
  }));
}

export function localUserMessage(
  id: string,
  text: string,
  attachments?: Array<{ name: string; contentType: string; url?: string }>,
  skillName?: string,
): LocalFlowMessage {
  return {
    id, role: 'user', content: text,
    // Issue 12: same skill part shape as a cloud user message, so
    // regenerate/retry/edit resends can carry the pick and restore
    // skill activation on the retry turn in either environment.
    parts: [
      ...(skillName
        ? [{ type: 'skill', name: skillName, provider: 'ocean' }]
        : []),
      { type: 'text', text },
    ],
    ...(attachments?.length
      ? { experimental_attachments: attachments } : {}),
  };
}

/**
 * Entry 7: additional directories added mid-session, per session.
 * Renderer record only (like the environment choice): the paths are
 * sent with each local turn and the host validates them; nothing
 * syncs to the Gateway.
 */
export const SESSION_ADDITIONAL_DIRS_KEY = 'ocean_session_additional_dirs.v1';

export function parseSessionAdditionalDirs(
  raw: string | null,
): Record<string, string[]> {
  try {
    const parsed = JSON.parse(raw ?? '{}') as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {};
    }
    const entries = Object.entries(parsed).flatMap(([id, dirs]) => {
      if (id === '__proto__' || id === 'constructor' || id === 'prototype'
          || !Array.isArray(dirs)) return [];
      const clean = [...new Set(dirs.filter(
        (dir): dir is string => typeof dir === 'string' && dir.length > 0,
      ))].slice(0, 16);
      return clean.length ? [[id, clean] as [string, string[]]] : [];
    });
    return Object.fromEntries(entries);
  } catch {
    return {};
  }
}

export function loadSessionAdditionalDirs(): Record<string, string[]> {
  try {
    if (typeof localStorage === 'undefined') return {};
    return parseSessionAdditionalDirs(
      localStorage.getItem(SESSION_ADDITIONAL_DIRS_KEY));
  } catch {
    return {};
  }
}

export function recordSessionAdditionalDirs(
  sessionId: string, directories: readonly string[],
): void {
  if (sessionId === '__proto__' || sessionId === 'constructor'
      || sessionId === 'prototype') return;
  try {
    if (typeof localStorage === 'undefined') return;
    const all = loadSessionAdditionalDirs();
    const entries = Object.entries(all)
      .filter(([id]) => id !== sessionId);
    if (directories.length) {
      entries.push([sessionId, [...directories].slice(0, 16)]);
    }
    localStorage.setItem(
      SESSION_ADDITIONAL_DIRS_KEY,
      JSON.stringify(Object.fromEntries(entries)));
  } catch { /* storage unavailable; dirs stay session-scoped */ }
}

/**
 * Fold the in-flight (or finished) local run into one assistant message
 * for the main flow: streamed text plus one tool-invocation part per
 * tool activity. A diff card rides as the tool result's `diff` field so
 * the shared ToolInvocationRenderer renders the same inline DiffCard as
 * cloud write tools — no local-only rendering path.
 */
export function localRunAssistantMessage(
  id: string, state: LocalRunState,
): LocalFlowMessage {
  const toolPart = (tool: LocalToolActivity): Record<string, unknown> => ({
    type: 'tool-invocation',
    toolCallId: tool.toolCallId,
    toolName: tool.name,
    state: tool.ok === undefined ? 'input-available'
      : tool.ok ? 'output-available' : 'output-error',
    input: tool.input ?? (tool.path ? { path: tool.path } : {}),
    ...(tool.ok !== undefined
      ? {
          output: {
            ...(tool.error ? { error: tool.error } : {}),
            ...(tool.output ? { output: tool.output } : {}),
            ...(tool.status ? { status: tool.status } : {}),
            ...(tool.truncated ? { truncated: true } : {}),
            ...(tool.card ? { diff: tool.card } : { ok: tool.ok }),
            ...(tool.checkpointId ? { checkpointId: tool.checkpointId } : {}),
          },
        }
      : {}),
  });
  const byId = new Map(state.tools.map((tool) => [tool.toolCallId, tool]));
  // Timeline order, so a turn reads the same live and after a reload: each
  // reasoning stretch keeps its own place instead of being pooled at the top.
  const parts: Array<Record<string, unknown>> = state.segments.length > 0
    ? state.segments.flatMap((segment) => {
        if (segment.type === 'tool') {
          const tool = byId.get(segment.toolCallId);
          return tool ? [toolPart(tool)] : [];
        }
        return segment.text ? [{ type: segment.type, text: segment.text }] : [];
      })
    : [
        ...(state.reasoning ? [{ type: 'reasoning', text: state.reasoning }] : []),
        ...state.tools.map(toolPart),
        ...(state.text ? [{ type: 'text', text: state.text }] : []),
      ];
  // A refused first turn (e.g. dirty checkout cannot switch to the
  // picked branch) errors before any text streams. The error must
  // land in the main flow, not only the side pane, or the send
  // looks like a silent no-op.
  if (state.status === 'error' && state.error) {
    parts.push({ type: 'text', text: state.error });
  }
  const content = [state.text,
    state.status === 'error' ? state.error : undefined,
  ].filter(Boolean).join('\n\n');
  return {
    id, role: 'assistant', content, parts,
    // A failed turn carries its error explicitly so the flow can
    // offer retry on this message (the local retry entry), instead
    // of the error being indistinguishable from reply text.
    ...(state.status === 'error' && state.error
      ? { error: state.error } : {}),
  };
}

/**
 * Server environment mark is authoritative (#3): a session stamped
 * 'local'/'cloud' on the server resolves to that even when the Desktop
 * localStorage record disagrees (cleared storage, another machine).
 * localStorage is only the fallback for unstamped legacy rows, then
 * stored local history as last-resort evidence.
 */
export function resolveSessionEnvironment(input: {
  serverEnvironment?: string | null;
  storedEnvironment?: SessionEnvironment;
  hasLocalHistory?: boolean;
}): SessionEnvironment {
  if (input.serverEnvironment === 'local'
      || input.serverEnvironment === 'cloud') {
    return input.serverEnvironment;
  }
  if (input.storedEnvironment) return input.storedEnvironment;
  return input.hasLocalHistory ? 'local' : 'cloud';
}

/**
 * Deterministic local title (#3): first line of the first user message,
 * truncated to 24 characters. Local turns never sync, so the title
 * lives in a localStorage overlay merged into the sidebar only — the
 * server row keeps its default title and no badge is rendered.
 */
export function deriveLocalTitle(text: string): string {
  const firstLine = text.split(/\r?\n/, 1)[0]?.trim() ?? '';
  return [...firstLine].slice(0, 24).join('');
}

export const LOCAL_TITLE_OVERLAY_KEY = 'ocean_local_titles.v1';

export function parseLocalTitles(
  raw: string | null,
): Record<string, string> {
  try {
    const parsed = JSON.parse(raw ?? '{}') as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    // Keys come from stored JSON: drop prototype-reaching names and
    // build via fromEntries (own-property definition, no assignment
    // through a user-controlled key).
    const entries = Object.entries(parsed).filter(
      ([id, title]) => id !== '__proto__' && id !== 'constructor'
        && id !== 'prototype'
        && typeof title === 'string' && title.trim(),
    ) as [string, string][];
    return Object.fromEntries(entries);
  } catch {
    return {};
  }
}

export function loadLocalTitles(): Record<string, string> {
  try {
    if (typeof localStorage === 'undefined') return {};
    return parseLocalTitles(localStorage.getItem(LOCAL_TITLE_OVERLAY_KEY));
  } catch {
    return {};
  }
}

export function recordLocalTitle(sessionId: string, title: string): void {
  if (!title.trim()) return;
  if (sessionId === '__proto__' || sessionId === 'constructor'
      || sessionId === 'prototype') return;
  try {
    if (typeof localStorage === 'undefined') return;
    const all = loadLocalTitles();
    if (all[sessionId]) return; // first message wins; later turns keep it
    const next = Object.fromEntries(
      [...Object.entries(all), [sessionId, title]],
    );
    localStorage.setItem(LOCAL_TITLE_OVERLAY_KEY, JSON.stringify(next));
  } catch { /* storage unavailable; title stays default */ }
}

/**
 * Worktree session overlay: sessionId -> branch ('' while the choice
 * is recorded but the first run has not reported its branch yet).
 * The server row carries no worktree info and local turns never
 * sync, so — like the title overlay — the choice made before the
 * first message is recorded locally, locked from then on, and read
 * back for the sidebar identifier and to restore isolation when the
 * session reopens. The host lookup backfills sessions that predate
 * the overlay.
 */
export const LOCAL_WORKTREE_OVERLAY_KEY = 'ocean_local_worktrees.v1';

export function parseLocalWorktrees(
  raw: string | null,
): Record<string, string> {
  try {
    const parsed = JSON.parse(raw ?? '{}') as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const entries = Object.entries(parsed).filter(
      ([id, branch]) => id !== '__proto__' && id !== 'constructor'
        && id !== 'prototype' && typeof branch === 'string',
    ) as [string, string][];
    return Object.fromEntries(entries);
  } catch {
    return {};
  }
}

export function loadLocalWorktrees(): Record<string, string> {
  try {
    if (typeof localStorage === 'undefined') return {};
    return parseLocalWorktrees(localStorage.getItem(LOCAL_WORKTREE_OVERLAY_KEY));
  } catch {
    return {};
  }
}

export function recordLocalWorktree(sessionId: string, branch = ''): void {
  if (sessionId === '__proto__' || sessionId === 'constructor'
      || sessionId === 'prototype') return;
  try {
    if (typeof localStorage === 'undefined') return;
    const all = loadLocalWorktrees();
    // A reported branch fills in the placeholder; never downgrade it.
    if (all[sessionId] && !branch) return;
    if (all[sessionId] === branch) return;
    const next = Object.fromEntries(
      [...Object.entries(all).filter(([id]) => id !== sessionId),
        [sessionId, branch]],
    );
    localStorage.setItem(LOCAL_WORKTREE_OVERLAY_KEY, JSON.stringify(next));
  } catch { /* storage unavailable; host lookup still restores */ }
}

/**
 * Branch pick overlay: sessionId -> branch chosen in "Where to
 * work" before the first message. Like the worktree overlay it is
 * recorded when the session is created, so a first send that the
 * host refuses (dirty checkout, deleted branch) retries with the
 * same pick after cleanup, and a reopened session's locked pill
 * shows the branch it was based on. The server row carries no
 * branch info and local turns never sync.
 */
export const LOCAL_BRANCH_OVERLAY_KEY = 'ocean_local_branches.v1';

export function parseLocalBranches(
  raw: string | null,
): Record<string, string> {
  try {
    const parsed = JSON.parse(raw ?? '{}') as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const entries = Object.entries(parsed).filter(
      ([id, branch]) => id !== '__proto__' && id !== 'constructor'
        && id !== 'prototype' && typeof branch === 'string' && branch.length > 0,
    ) as [string, string][];
    return Object.fromEntries(entries);
  } catch {
    return {};
  }
}

export function loadLocalBranches(): Record<string, string> {
  try {
    if (typeof localStorage === 'undefined') return {};
    return parseLocalBranches(localStorage.getItem(LOCAL_BRANCH_OVERLAY_KEY));
  } catch {
    return {};
  }
}

export function recordLocalBranch(sessionId: string, branch: string): void {
  if (!branch || sessionId === '__proto__' || sessionId === 'constructor'
      || sessionId === 'prototype') return;
  try {
    if (typeof localStorage === 'undefined') return;
    const all = loadLocalBranches();
    if (all[sessionId] === branch) return;
    const next = Object.fromEntries(
      [...Object.entries(all).filter(([id]) => id !== sessionId),
        [sessionId, branch]],
    );
    localStorage.setItem(LOCAL_BRANCH_OVERLAY_KEY, JSON.stringify(next));
  } catch { /* storage unavailable; the pill falls back to current */ }
}

/**
 * Branch pill visibility (design shape): a local session bound to a
 * folder the host verified as a git repository. The pill stays
 * after the first message locks the pick (read-only, like the
 * environment chip); cloud sessions, non-git folders, unbound
 * drafts and detection failures show no pill. Cloud has no branch
 * capability here — the same control simply does not render, the
 * existing local/cloud facet rule.
 */
/**
 * Workspace path for the composer across draft -> session creation.
 * The draft folder pick must carry into the just-created session
 * synchronously: the server binding read is async and the first
 * message auto-submits immediately, so falling back to the first
 * registered workspace (or none) would run the first turn — and
 * apply the branch pick — in the wrong repository, or drop the
 * branch entirely. The carried path only matches its own session.
 */
export function resolveSelectedWorkspacePath(input: {
  sessionId: string | null;
  workspacePath?: string | null;
  draftWorkspacePath?: string;
  draftBoundWorkspace?: { sessionId: string; path: string } | null;
}): string | undefined {
  if (!input.sessionId) return input.draftWorkspacePath;
  return input.workspacePath
    ?? (input.draftBoundWorkspace?.sessionId === input.sessionId
      ? input.draftBoundWorkspace.path : undefined);
}

export function branchPillVisible(input: {
  environment: SessionEnvironment;
  workspacePath?: string;
  workspaceIsGit: boolean | null;
}): boolean {
  return input.environment === 'local'
    && Boolean(input.workspacePath)
    && input.workspaceIsGit === true;
}

/** Branch search in the picker: case-insensitive substring, host
 * order preserved (current first). */
export function filterBranches(
  branches: readonly string[], query: string,
): string[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [...branches];
  return branches.filter(branch => branch.toLowerCase().includes(needle));
}

/**
 * Apply a "Where to work" branch pick (Williams, 2026-12-28:
 * selecting switches immediately, not on first send). With New
 * worktree on the pick is only recorded as the worktree's base
 * branch — the main checkout must not move, or isolation is
 * meaningless. With it off the bound folder's checkout switches
 * now, through the host's existing switch (dirty/conflict/missing
 * branch refuses). A refusal throws so the caller keeps the pill
 * on the old branch and shows the reason; the failed pick is
 * never recorded as applied. Already on the branch is a no-op.
 */
export async function applyBranchPick(input: {
  worktree: boolean;
  workspacePath?: string;
  branch: string;
  currentBranch: string | null;
  switchBranch?: LocalSessionBridge['switchLocalBranch'];
}): Promise<'recorded' | 'already' | 'switched'> {
  if (input.worktree) return 'recorded';
  if (input.currentBranch === input.branch) return 'already';
  if (!input.workspacePath || !input.switchBranch) {
    throw new Error(
      `Cannot switch to branch ${input.branch}: `
      + 'the local host cannot switch branches. Nothing was changed.');
  }
  const result = await input.switchBranch(input.workspacePath, input.branch);
  return result.switched ? 'switched' : 'already';
}

const DEFAULT_SESSION_TITLES = new Set(['New Chat', '新对话']);

/** Merge the local title overlay into sidebar rows. Only local-marked
 * rows still carrying a default server title are overlaid, so an
 * explicit rename (non-default server title) always wins. */
export function applyLocalTitleOverlay<T extends {
  id: string; title: string; executionEnvironment?: string | null;
}>(conversations: readonly T[], titles: Record<string, string>): T[] {
  return conversations.map((chat) => {
    const overlay = titles[chat.id];
    if (!overlay || chat.executionEnvironment !== 'local'
        || !DEFAULT_SESSION_TITLES.has(chat.title)) {
      return chat;
    }
    return { ...chat, title: overlay };
  });
}

/**
 * Insert the fork divider at the retained-turns position of the
 * restored history (#5). Rewind truncates later turns, so the marker
 * sits where the conversation forked; new turns append after it.
 */
export function insertForkMarker(
  sessionId: string,
  history: readonly LocalFlowMessage[],
  fork: LocalRewindFork | undefined,
): LocalFlowMessage[] {
  if (!fork) return [...history];
  const at = Math.min(Math.max(fork.retainedTurns, 0), history.length);
  const marker: LocalFlowMessage = {
    id: `local-fork-${sessionId}-${fork.turnIndex}`,
    role: 'assistant',
    content: '',
    parts: [],
    forkMarker: { turnIndex: fork.turnIndex },
  };
  return [...history.slice(0, at), marker, ...history.slice(at)];
}

/** Turn index of a user message in the local flow (0-based), or -1.
 * Fork markers are not turns and never counted. */
export function localTurnIndexOf(
  messages: readonly LocalFlowMessage[], messageId: string,
): number {
  let turnIndex = -1;
  for (const message of messages) {
    if (message.forkMarker) continue;
    if (message.role === 'user') turnIndex++;
    if (message.id === messageId) {
      return message.role === 'user' ? turnIndex : -1;
    }
  }
  return -1;
}
