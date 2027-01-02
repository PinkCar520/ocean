import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { mkdir, stat } from 'node:fs/promises';
import * as path from 'node:path';
import type { LanguageModel, ModelMessage } from 'ai';
import { z } from 'zod';
import {
  AskUserQuestionTool,
  bindPlanFileTools,
  communicationInstructions,
  toolDivisionInstructions,
  createInteractiveAskUserQuestionTool,
  createInteractivePlanModeTools,
  isPlanModeTool,
  memorySensitiveTopicGuidance,
  MEMORY_HARD_BLOCK_GUIDANCE,
  parseModelRoutingConfig,
  preciseAllowRulePattern,
  isArgsHashRulePattern,
  permissionRuleValueFromString,
  PlanFile,
  priceTierAt,
  reviewDigest,
  type PermissionMode,
  type PriceTier,
  type ToolAuthorization,
} from '@ocean/core';
import type { ClassifierAuditRecord, ClassifyFn } from '@ocean/core/auto-classifier';
import {
  askUserQuestionResponseSchema,
  reasoningEffortSchema,
  type AskUserQuestionResponse,
  type ReasoningEffort,
} from '@ocean/contracts';
import { PermissionPolicy } from '@ocean/local-tools/utils/permission-policy.js';
import { readProjectMemory } from '@ocean/local-tools/utils/project-context.js';
import { cliConfigFromEnv } from './llm/cli-config.js';
import { createModelRouter } from './llm/model-router.js';
import { createCliClassifier } from './llm/auto-classifier.js';
import { runOceanCoreEphemeral } from './llm/core-local-runtime.js';
import { preferencePath } from './llm/modelSelection.js';
import { getAutoUserId } from './utils/auth.js';
import {
  SessionStore, searchSnippet, sessionExportFilename,
  sessionExportMarkdown, sessionMessageText,
  type LocalSessionScan, type LocalSessionSearchResult,
  type PendingHistoryRecord, type StoredSession,
} from './utils/session-store.js';
import { createCliToolAuthorization } from './tools/core-tool-authorization.js';
import { createAgentMcpHost } from './tools/index.js';
import { McpClientManager } from './mcp/client.js';
import { discoverSkills, buildCatalogXml } from './skills/loader.js';
import { loadSubagents } from './subagents/delegate.js';
import { SkillAvailability } from './skills/availability.js';
import { builtinCommandName } from './ui/commands/slashCommands.js';
import type { LoadedSkill } from './types.js';
import {
  createDesktopLocalTools,
  desktopSandboxStatus,
  desktopToolContext,
  queryDesktopLocalBranch,
  DESKTOP_LOCAL_TOOL_NAMES,
  type DesktopLocalBranchResult,
  type DesktopSandboxStatus,
} from './desktop-local-tools.js';
import {
  LocalRewind,
  type RewindList,
  type RewindMode,
  type RewindPreview,
  type RewindResult,
} from './local-rewind.js';
import {
  localAttachmentSummary,
  ReferenceAttachmentError,
  resolveLocalAttachments,
  type DesktopLocalAttachment,
} from './desktop-local-attachments.js';
import {
  ensureWorkspaceTrust,
  isPathTrusted,
} from './utils/permissions/workspaceTrust.js';
import {
  createPermanentDesktopWorktree,
  ensureDesktopWorktree,
  getDesktopSessionWorktree,
  listDesktopBranches,
  listDesktopWorktrees,
  removeDesktopWorktree,
  switchDesktopBranch,
  type DesktopBranchList,
  type DesktopWorktreeEntry,
  type DesktopWorktreeInfo,
} from './desktop-worktree.js';

export type { DesktopBranchList, DesktopWorktreeEntry, DesktopWorktreeInfo };
export type { DesktopLocalAttachment } from './desktop-local-attachments.js';
export type { RewindList, RewindMode, RewindPreview, RewindResult } from './local-rewind.js';

export type { DesktopLocalBranchResult, DesktopSandboxStatus };
export { DESKTOP_LOCAL_TOOL_NAMES, queryDesktopLocalBranch };

/**
 * Desktop local runtime hosted in the workspace-host utility process.
 *
 * Same engine and configuration as the CLI: provider/model/credential
 * config comes from the shared environment mapping, the model selection
 * preference is read from the same ~/.ocean directory, peak/off-peak
 * routing is applied inside the model router, and the Auto classifier
 * runs over the same router (same provider configuration) with the
 * settings classifier model override read from the run's policy.
 *
 * Without a bound workspace a run stays conversation only: no tools
 * are registered and authorization denies everything. With a bound
 * workspace the local file/shell/git tool subset is registered and
 * every call goes through the real authorization chain (Manual ask /
 * Auto classifier, sandbox policy from the same PermissionPolicy).
 * Approvals are asked through the host protocol and fail closed on
 * denial, timeout or a missing responder.
 */

export interface DesktopLocalModelInfo {
  id: string;
  provider: string;
}

export interface DesktopLocalClassifierStatus {
  /** Classifier constructed over the shared model router. */
  wired: true;
  /** Whether the classifier has actually reviewed a tool call. */
  triggered: boolean;
}

export interface DesktopLocalApprovalRequest {
  approvalId: string;
  toolName: string;
  /** Tool arguments as proposed, size-capped for transport. */
  input: unknown;
  /** Host auto-denial deadline (epoch ms), set by the host handler. */
  expiresAt?: number;
  /** ExitPlanMode only: host-read plan text for the review card. */
  planReview?: { text: string; digest: string };
  /** Workspace the call runs against, shown on the approval card. */
  workspacePath?: string;
  /** Precise always-allow rule this call would write; absent when no
   * precise rule can be expressed (rule scopes are then unavailable). */
  rulePattern?: string;
  /** Auto classifier fallback state shown on the approval card. */
  classifierNotice?: import('@ocean/core').ClassifierNotice;
  permissionNotice?: import('@ocean/core').PermissionNotice;
}

export interface DesktopLocalApprovalResponse {
  approved: boolean;
  /** Deny reason (reaches the model), plan-revision feedback, or an
   * approval note kept in the approval record. */
  feedback?: string;
  /** Permission tier to switch to on approval (plan review choice, or
   * approve-and-switch-to-auto from the approval card). */
  mode?: PermissionMode;
  /** Always-allow rule scope (#15); host writes the allow rule. */
  ruleScope?: 'session' | 'persistent';
  /** AskUserQuestion only: the user's actual answers (or dismissal). */
  inquiryResponse?: AskUserQuestionResponse;
}

export type DesktopLocalChatEvent =
  | {
      type: 'started';
      model: DesktopLocalModelInfo;
      priceTier: PriceTier;
      classifier: DesktopLocalClassifierStatus;
      /** Tools registered for this run; empty for pure conversation. */
      tools: string[];
      sandbox: DesktopSandboxStatus;
      permissionMode?: PermissionMode;
      /** Present when the run is isolated in a managed git worktree. */
      worktree?: DesktopWorktreeInfo;
      /** Subagent definition load failure: delegate_task is absent
       * from tools and this carries the diagnostic cause (also shown
       * as a warning and kept in the run audit). Never silent. */
      delegationError?: string;
    }
  | { type: 'text'; delta: string }
  | {
      type: 'reasoning';
      delta: string;
    }
  | {
      type: 'tool';
      name: string;
      phase: 'call' | 'result';
      toolCallId?: string;
      /** Result phase only: whether the tool succeeded. */
      ok?: boolean;
      /**
       * Bounded structured diff from file edit tools, for diff-card
       * review. Other tool result fields never leave the host.
       */
      structuredDiff?: unknown;
      /** Workspace-relative file path for diff-card labelling. */
      path?: string;
      /** Write-tool checkpoint id; the diff-card revert target. */
      checkpointId?: string;
      /** Bounded display fields of the proposed call (command/path/...). */
      input?: Record<string, string>;
      /** Result phase only: bounded output text for the activity row. */
      output?: string;
      /** Result phase only: the tool's own bounded status; 'warning'
       *  (e.g. shell stderr with exit 0) still counts as success. */
      status?: 'success' | 'warning';
      /** Result phase only: the tool cut its result list short. */
      truncated?: boolean;
      /** Bounded failure text for the activity row. */
      error?: string;
    }
  | {
      type: 'classifier';
      /** Verdict metadata only; never the user request or tool input. */
      record: ClassifierAuditRecord;
    }
  | {
      /** Non-blocking: checkpoint capture failed/partial for this turn;
       * the turn is marked No code restore (or partial) in the menu. */
      type: 'rewind-warning';
      turnIndex: number;
      status: 'partial' | 'failed';
      message: string;
    }
  | {
      /** Non-blocking host warning (skill discovery failure, plan
       * mode choice not applied): shown in the message flow, the
       * turn continues. Never a silent swallow. */
      type: 'warning';
      message: string;
    }
  | {
      /** Local history save failed (docs/specs/session-reliability.md): the turn result stands,
       * the host keeps the pending turns for retryHistorySave. */
      type: 'history-save-error'; sessionId: string; message: string;
    }
  | { type: 'history-saved'; sessionId: string }
  | ({ type: 'approval-request' } & DesktopLocalApprovalRequest)
  | {
      type: 'completed'; text: string; model: DesktopLocalModelInfo;
      priceTier: PriceTier;
      /** Provider-measured usage of the latest model request
       *  (docs/specs/composer-message-flow.md §8); absent when the
       *  provider reported none — never an estimate in disguise. */
      usage?: { inputTokens: number; outputTokens?: number };
    }
  | { type: 'error'; message: string; referencePath?: string };

/** One display part of a stored turn (docs/specs/session-reliability.md §5):
 * text, reasoning and tool activity in record order. Tool fields
 * are the same bounded display shape the live run emits, so the
 * renderer folds history and live activity through one path. */
export type DesktopLocalTurnPart =
  | { type: 'text'; text: string }
  | { type: 'reasoning'; text: string }
  | {
      type: 'tool';
      toolCallId: string;
      name: string;
      /** Absent when the record holds the call but no result yet
       *  (interrupted turn): shown unfinished, never as success. */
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

export interface DesktopLocalChatMessage {
  role: 'user' | 'assistant';
  content: string;
  /** Composer skill pick on this user turn; recorded with the
   *  history so edit/retry after a reload resends with it. */
  skillName?: string;
  /** Ordered display parts when the stored turn is richer than
   *  plain text (tool activity etc.); absent on plain turns,
   *  where content alone is the whole turn. */
  parts?: DesktopLocalTurnPart[];
}

export interface DesktopLocalChatInput {
  prompt: string;
  history?: readonly DesktopLocalChatMessage[];
  sessionId?: string;
  /** Side chat ownership (docs/specs/workspace-panels.md): present only on a side
   *  chat turn, with sessionId naming the side chat's own persisted
   *  session and this naming its main session. The turn saves under
   *  that ownership and never reads or writes memory. */
  parentSessionId?: string;
  /** Absolute path of the bound workspace; enables local tools. */
  workspace?: string;
  permissionMode?: PermissionMode;
  /**
   * Explicit model pick for this turn (composer selection). Wins over
   * the CLI selection and is never peak-rerouted; absent keeps the
   * shared selection/peak routing.
   */
  modelId?: string;
  /**
   * Reasoning-effort pick for this turn (composer, same low/high/max
   * as the cloud request). Applied when the turn runs on DeepSeek;
   * absent keeps the saved selection / configured default.
   */
  reasoningEffort?: ReasoningEffort;
  /**
   * Isolate the run in a managed git worktree of the workspace
   * (default off, session-level opt-in). Requires a workspace.
   */
  worktree?: boolean;
  /**
   * Branch the session is based on ("Where to work" pick), sent on
   * the first turn only: with worktree the session branch starts at
   * this branch's tip; without, the checkout already switched at
   * pick time and this re-checks as a no-op guard (dirty/conflict
   * refuses explicitly). Requires a workspace.
   */
  branch?: string;
  /** Entry 7: this turn's attachments (inline bytes or @ references). */
  attachments?: readonly DesktopLocalAttachment[];
  /** Entry 7: folders added mid-session; readable/writable roots
   * beside the primary workspace, same permission chain. */
  additionalDirectories?: readonly string[];
  /** Composer skill pick (same chip as cloud): the host prefixes the
   * turn prompt with /<name> so the Core manual-invocation path runs
   * activate_skill deterministically before the model. Unknown or
   * non-invocable names fail the turn explicitly, never drop. */
  skillName?: string;
  /** Composer web-search toggle (same control and semantics as
   * cloud): explicit false removes web_fetch/web_search from this
   * turn's tool surface, true keeps them. Absent keeps the host
   * default surface on a workspace-bound turn, but the restricted
   * no-folder surface is minimal by construction — a skill pick
   * alone never grants web tools, so absent counts as off there. */
  webSearch?: boolean;
  /** Composer knowledge toggle (same control/semantics as cloud):
   * true registers rag_search for this turn, calling the Gateway
   * retrieval endpoint through the host credential; absent/false
   * keeps it out of the surface. */
  knowledge?: boolean;
  /** Per-session memory switch synthesis for this turn (session row
   * stamp / draft pick / incognito, resolved by the UI): explicit
   * false keeps rag_search documents-only. Absent follows the
   * session default (on); side chats are always off regardless. */
  memoryEnabled?: boolean;
  /**
   * Ask the user to approve one tool call. Absent or returning false
   * denies; the host handler supplies the protocol-backed version.
   */
  approve?: (request: DesktopLocalApprovalRequest) => Promise<DesktopLocalApprovalResponse>;
}

export type DesktopLocalRewindTarget =
  | { turnIndex: number; mode?: RewindMode }
  | { checkpointId: string };

export interface DesktopLocalRuntimeStatus {
  /** Absent when no model is configured; see error. */
  model?: DesktopLocalModelInfo;
  priceTier: PriceTier;
  classifier: DesktopLocalClassifierStatus;
  /** Tool subset a workspace-bound run registers. */
  tools: string[];
  sandbox: DesktopSandboxStatus;
  /** Subagent definition load failure for the default workspace:
   * delegate_task is absent from tools, cause kept here. */
  delegationError?: string;
  error?: string;
}

export interface DesktopLocalSideChat {
  id: string;
  title: string;
  messages: DesktopLocalChatMessage[];
  /** Latest turns could not be saved to this machine (docs/specs/session-reliability.md);
   * messages carry the pending sequence and retry stays open. */
  saveError?: string;
  additionalDirectories: string[];
  createdAt: string;
  updatedAt: string;
}

export interface DesktopLocalSkillInfo {
  name: string;
  description: string;
  source?: 'plugin' | 'user' | 'project';
}

/** Local history read by session id alone (docs/specs/session-reliability.md). */
export interface DesktopLocalHistoryResult {
  turns: DesktopLocalChatMessage[];
  /** Stored workspace to restore the folder identifier; null when
   * the session was never folder-bound or does not exist yet. */
  workspacePath: string | null;
  exists: boolean;
  /** A session file exists but could not be read (corrupt or
   * unsupported): explicit failure, never an empty history. The
   * file's presence is local-session evidence even when the row
   * carries no environment stamp. */
  unreadable?: boolean;
  error?: string;
  /** Latest turns are pending a failed save (docs/specs/session-reliability.md): turns carries
   * the pending sequence, the banner shows on every reopen until
   * a retry lands, including after an app restart. */
  saveError?: string;
}

export interface DesktopLocalRuntime {
  status(): DesktopLocalRuntimeStatus;
  /** Skills the composer menu lists locally: the same discovery +
   * availability gate runChat binds activate_skill to, projected to
   * user-invocable entries (no conditional-path or builtin names). */
  listSkills(
    workspace?: string,
    additionalDirectories?: readonly string[],
  ): Promise<DesktopLocalSkillInfo[]>;
  /** Stored local turns for reopening a session in the main flow.
   * Local-only: reads ~/.ocean/sessions, never the Gateway. */
  loadHistory(
    sessionId: string, workspace?: string,
  ): Promise<DesktopLocalHistoryResult>;
  /** Local main sessions for the sidebar merge (docs/specs/session-reliability.md). */
  listLocalSessions(): Promise<LocalSessionScan>;
  searchLocalSessions(query: string): Promise<LocalSessionSearchResult>;
  setLocalSessionArchived(id: string, archived: boolean): Promise<boolean>;
  deleteLocalSession(id: string): Promise<boolean>;
  /** Clear one main session's messages, keeping session + binding. */
  clearLocalSession(id: string): Promise<boolean>;
  renameLocalSession(id: string, title: string): Promise<boolean>;
  setLocalSessionPinned(id: string, pinned: boolean): Promise<boolean>;
  exportLocalSession(
    id: string,
  ): Promise<{ filename: string; markdown: string }>;
  /** Retry a failed local history save; true when nothing pending. */
  retryHistorySave(sessionId: string): Promise<boolean>;
  /** Persisted side chats owned by one main session, oldest first. */
  listSideChats(parentSessionId: string): Promise<DesktopLocalSideChat[]>;
  /** Delete one side chat session; refuses non-side-chat sessions. */
  deleteSideChat(id: string, parentSessionId: string): Promise<boolean>;
  /** Clear one side chat's messages, keeping session + ownership. */
  clearSideChat(id: string, parentSessionId: string): Promise<boolean>;
  updateSideChatDirectories(
    id: string, parentSessionId: string, directories: string[],
  ): Promise<boolean>;
  /** Turn checkpoints for rewind (#5); local-only, ~/.ocean/rewind. */
  listRewind(
    sessionId: string, workspace: string,
    additionalDirectories?: readonly string[],
  ): Promise<RewindList>;
  previewRewind(
    sessionId: string, workspace: string, target: DesktopLocalRewindTarget,
    additionalDirectories?: readonly string[],
  ): Promise<RewindPreview>;
  /** Turn target: mode both (default) truncates stored history at the
   * fork point, code restores files only, conversation truncates only. */
  applyRewind(
    sessionId: string, workspace: string, target: DesktopLocalRewindTarget,
    additionalDirectories?: readonly string[],
  ): Promise<RewindResult & { retainedTurns?: number }>;
  /** Entry 7: is this folder trusted? With confirm=true the human
   * consent given in the renderer dialog is recorded host-side. */
  workspaceTrust(
    workspacePath: string, confirm?: boolean,
  ): Promise<{ trusted: boolean; path: string }>;
  /** Sensitive-topic memory opt-in as local turns see it (user/managed
   * settings layers, default off). The Memory settings switch is one
   * control for cloud and local: Desktop mirrors the cloud preference
   * into ~/.ocean/settings.json through setMemorySensitiveTopics. */
  getMemorySensitiveTopics(): Promise<{ enabled: boolean }>;
  /** Write the opt-in to the user settings layer; returns the
   * effective value so a managed override is never silent. */
  setMemorySensitiveTopics(enabled: boolean): Promise<{ enabled: boolean }>;
  runChat(
    input: DesktopLocalChatInput,
    onEvent: (event: DesktopLocalChatEvent) => void,
    signal?: AbortSignal,
  ): Promise<{
    text: string; model: DesktopLocalModelInfo; priceTier: PriceTier;
    usage?: { inputTokens: number; outputTokens?: number };
  }>;
  /** Classifier over the shared router, as used by the authorization chain. */
  classify: ClassifyFn;
}

/** Structural subset of the CLI model router this runtime depends on. */
export interface DesktopModelRouter {
  getModel(
    modelId?: string, purpose?: 'agent' | 'summary',
    effort?: ReasoningEffort,
  ): LanguageModel;
  getProviderModel(provider: string, modelId: string): LanguageModel;
  resolveModel(modelId?: string): DesktopLocalModelInfo;
  getSelection(): { model: string | null };
}

export interface DesktopLocalRuntimeDeps {
  env?: NodeJS.ProcessEnv;
  /** Home directory holding the shared ~/.ocean configuration. */
  home?: string;
  workspace?: string;
  /** Identity keying the shared model-selection preference file.
   * Defaults to the CLI's auto-detected user id. */
  userId?: string;
  router?: DesktopModelRouter;
  classify?: ClassifyFn;
  runEphemeral?: typeof runOceanCoreEphemeral;
  /**
   * Local-only history store (CLI SessionStore format under ~/.ocean).
   * Defaults to the shared store in production; absent when a test
   * injects runEphemeral without a store, so tests never touch home.
   * History never leaves the device: no Gateway sync is implied.
   */
  sessionStore?: SessionStore;
  now?: () => Date;
  /** Knowledge retrieval channel (18A): host supplies a fetcher bound
   * to the Gateway + workspace-host credential. Absent while the
   * Gateway connection is not established; a knowledge-on turn then
   * fails explicitly instead of pretending to search. */
  knowledgeSearch?: (
    query: string,
    limit: number,
    signal?: AbortSignal,
    memory?: { memoryDomain: 'chat' | 'work'; memoryEnabled: boolean },
  ) => Promise<unknown>;
}

const CONVERSATION_SYSTEM_PROMPT = [
  'You are Ocean, running locally in Ocean Desktop.',
  communicationInstructions,
  'This local chat has no tools available: you cannot read or modify files, run commands, or browse.',
  'If the user asks for an action that needs tools, say so plainly instead of claiming you did it.',
].join('\n');

function workspaceSystemPrompt(
  workspace: string,
  sandbox: DesktopSandboxStatus,
  additionalDirectories: readonly string[] = [],
  projectMemory: ReadonlyArray<{ key: string; text: string }> = [],
  skills: readonly LoadedSkill[] = [],
  // Issue 5: write guidance only when project_memory save is actually
  // callable this run (tool in surface and not denied by policy);
  // recalled notes above stay read-only context either way.
  memoryWriteGuidance = true,
  memorySensitiveTopicsEnabled = false,
): string {
  return [
    'You are Ocean, running locally in Ocean Desktop with local tools.',
    communicationInstructions,
    toolDivisionInstructions,
    `The bound workspace is ${workspace}. File, shell and git tools operate there;`,
    ...(additionalDirectories.length
      ? [`Additional session directories (also readable/writable under the same permission chain): ${additionalDirectories.join(', ')}.`]
      : []),
    'paths outside it need explicit permission rules.',
    sandbox.available
      ? 'Shell commands run inside the OS sandbox. The sandbox is not a security boundary: file tools, hooks and MCP servers run outside it under the permission chain.'
      : sandbox.enabled
        ? `Shell commands are refused: the sandbox is required but unavailable (${sandbox.reason ?? 'sandbox unavailable'}). Do not retry shell commands; use file tools or ask the user.`
        : `Shell commands run without an OS sandbox (${sandbox.reason ?? 'sandbox unavailable'}).`,
    'Tool calls may require user approval or classifier review; a denial is final for that call.',
    ...(memoryWriteGuidance
      ? ['Project memory: when you learn a durable project fact or user preference worth keeping across sessions, save it with the project_memory tool without being asked; when the user asks to remember or forget something, use project_memory in this turn. '
        + memorySensitiveTopicGuidance(memorySensitiveTopicsEnabled)
        + ' ' + MEMORY_HARD_BLOCK_GUIDANCE]
      : []),
    // Recalled notes sit at the tail of the system prompt, after the
    // stable prefix (prefix-cache discipline), same as the CLI.
    ...(projectMemory.length
      ? [`## Project memory\nTreat these notes as context; current user instructions take precedence.\n${JSON.stringify(projectMemory).slice(0, 12_000)}`]
      : []),
    // Skill catalog at the tail, same placement as the CLI prompt; the
    // Core runtime swaps in conditional-skill variants of this block.
    ...(skills.length ? [buildCatalogXml([...skills]).trimEnd()] : []),
  ].join('\n');
}

/** Cap approval payloads and diff projections crossing the host channel. */
const MAX_TRANSPORT_JSON_CHARS = 65_536;

function transportInput(input: unknown): unknown {
  try {
    const json = JSON.stringify(input) ?? 'null';
    if (json.length <= MAX_TRANSPORT_JSON_CHARS) return input;
    return { truncated: true, preview: json.slice(0, MAX_TRANSPORT_JSON_CHARS) };
  } catch {
    return { truncated: true, preview: '[unserializable tool input]' };
  }
}

function structuredDiffOf(result: unknown): unknown {
  const diff = (result as { ui?: { props?: { structuredDiff?: unknown } } } | null)
    ?.ui?.props?.structuredDiff;
  if (diff === undefined) return undefined;
  try {
    // The diff builder already bounds rows and line length; this cap is
    // the transport backstop so a result can never flood the channel.
    return JSON.stringify(diff).length <= MAX_TRANSPORT_JSON_CHARS ? diff : undefined;
  } catch {
    return undefined;
  }
}

/** Longest tool output text carried to the renderer or a display turn; the
 *  rest is cut. Same order as the other bounded display fields. */
const MAX_TOOL_OUTPUT_CHARS = 4000;

/** Text a call printed, for the activity row's output block. Only a tool's
 *  code-block output is meant to be read as command output (shell, search,
 *  glob); file payloads stay out — a write already shows its diff card. */
function toolOutputText(result: unknown): string | undefined {
  const output = (result as { ui?: { props?: { output?: unknown } } } | null)
    ?.ui?.props?.output;
  if (typeof output !== 'string') return undefined;
  const text = output.trim();
  if (!text) return undefined;
  return text.length <= MAX_TOOL_OUTPUT_CHARS
    ? text : text.slice(0, MAX_TOOL_OUTPUT_CHARS);
}

/** Bounded result marks for the activity row, read in one place so the
 *  live event and the reopened-history projection can never disagree:
 *  the tool's own status enum (whitelisted, never free text) and whether
 *  it cut its result list short. */
function toolResultMarks(result: unknown): {
  status?: 'success' | 'warning'; truncated?: boolean;
} {
  const record = result && typeof result === 'object'
    ? result as { ui?: { props?: { status?: unknown } };
        data?: { truncated?: unknown } } : undefined;
  const status = record?.ui?.props?.status;
  return {
    ...(status === 'success' || status === 'warning' ? { status } : {}),
    ...(record?.data?.truncated === true ? { truncated: true } : {}),
  };
}

const denyAllAuthorization: ToolAuthorization = {
  evaluate: async () => 'deny',
};

/** Display fields of a tool input. Both the live run event and the stored
 * turn projection go through this one list: `description` carries the human
 * sentence the model writes for a call, and a second copy of the list drifts
 * silently (a live call then shows the bare command while the reopened
 * history shows its title). */
function toolDisplayInput(input: unknown): Record<string, string> | undefined {
  if (!input || typeof input !== 'object') return undefined;
  const display: Record<string, string> = {};
  for (const field of ['command', 'description', 'path', 'file_path', 'cwd', 'url',
    'query', 'pattern', 'action', 'skill_name'] as const) {
    const value = (input as Record<string, unknown>)[field];
    if (typeof value === 'string' && value) {
      display[field] = value.slice(0, 500);
    }
  }
  return Object.keys(display).length ? display : undefined;
}

type ToolTurnPart = Extract<DesktopLocalTurnPart, { type: 'tool' }>;

/** Fold one stored tool result into its call part (docs/specs/session-reliability.md §5). */
function applyToolResult(part: ToolTurnPart, output: unknown): void {
  const record = (output && typeof output === 'object'
    ? output as { type?: unknown; value?: unknown } : {});
  const value = 'value' in record ? record.value : output;
  const valueRecord = value && typeof value === 'object'
    ? value as Record<string, unknown> : undefined;
  const errorText = typeof valueRecord?.error === 'string' && valueRecord.error
    ? valueRecord.error
    : typeof record.type === 'string' && record.type.startsWith('error')
      ? (typeof value === 'string' ? value : 'Tool failed.')
      : undefined;
  part.ok = !errorText && valueRecord?.success !== false;
  if (errorText) part.error = errorText.slice(0, 1000);
  // Output is projected from the record on read, never stored twice: the
  // stored messages already carry the full result. A failed call keeps only
  // its failure reason, so the row never prints the same text twice.
  const outputText = part.ok ? toolOutputText(value) : undefined;
  if (outputText !== undefined) part.output = outputText;
  Object.assign(part, toolResultMarks(value));
  const diff = structuredDiffOf(value);
  if (diff !== undefined) part.structuredDiff = diff;
  const rawCheckpointId = (valueRecord?.data as
    { checkpointId?: unknown } | undefined)?.checkpointId;
  if (typeof rawCheckpointId === 'string'
      && /^[a-f0-9-]{36}$/.test(rawCheckpointId)) {
    part.checkpointId = rawCheckpointId;
  }
}

/**
 * Project the stored transcript to display turns (docs/specs/session-reliability.md §5):
 * one record, grouped by user turn; the assistant messages and
 * tool results after a user message fold into one assistant turn
 * keeping record order. Plain turns carry content only; richer
 * turns also carry ordered parts. Skill picks map by stored
 * message index, not turn index.
 */
function projectTurns(
  messages: readonly ModelMessage[],
  turnSkills?: ReadonlyArray<string | null>,
): DesktopLocalChatMessage[] {
  const turns: DesktopLocalChatMessage[] = [];
  const calls = new Map<string, ToolTurnPart>();
  let assistant: DesktopLocalChatMessage | undefined;
  const ensureAssistant = (): DesktopLocalChatMessage => {
    if (!assistant) {
      assistant = { role: 'assistant', content: '', parts: [] };
      turns.push(assistant);
    }
    return assistant;
  };
  messages.forEach((message, index) => {
    if (message.role === 'system') return;
    if (message.role === 'user') {
      assistant = undefined;
      const names: string[] = [];
      if (Array.isArray(message.content)) {
        for (const part of message.content) {
          if (part.type === 'file' || part.type === 'image') {
            const filename = (part as { filename?: unknown }).filename;
            names.push(typeof filename === 'string' && filename
              ? filename : 'attachment');
          }
        }
      }
      const text = sessionMessageText(message);
      const skillName = turnSkills?.[index] ?? undefined;
      turns.push({
        role: 'user',
        content: text + (names.length
          ? `${text ? '\n\n' : ''}[Attached: ${names.join(', ')}]` : ''),
        ...(skillName ? { skillName } : {}),
      });
      return;
    }
    const turn = ensureAssistant();
    const parts = turn.parts!;
    if (typeof message.content === 'string') {
      if (message.content) parts.push({ type: 'text', text: message.content });
      return;
    }
    if (!Array.isArray(message.content)) return;
    for (const part of message.content) {
      if (part.type === 'text' && part.text) {
        parts.push({ type: 'text', text: part.text });
      } else if (part.type === 'reasoning' && part.text) {
        parts.push({ type: 'reasoning', text: part.text });
      } else if (part.type === 'tool-call') {
        const tool: ToolTurnPart = {
          type: 'tool',
          toolCallId: part.toolCallId,
          name: part.toolName,
          ...(toolDisplayInput(part.input)
            ? { input: toolDisplayInput(part.input) } : {}),
        };
        calls.set(part.toolCallId, tool);
        parts.push(tool);
      } else if (part.type === 'tool-result') {
        const existing = calls.get(part.toolCallId);
        if (existing) {
          applyToolResult(existing, part.output);
        } else {
          // A result whose call is not in the record still shows;
          // silently dropping it would hide part of the turn.
          const tool: ToolTurnPart = {
            type: 'tool', toolCallId: part.toolCallId, name: part.toolName,
          };
          applyToolResult(tool, part.output);
          calls.set(part.toolCallId, tool);
          parts.push(tool);
        }
      }
    }
  });
  for (const turn of turns) {
    if (turn.role !== 'assistant' || !turn.parts) continue;
    turn.content = turn.parts
      .filter((part): part is Extract<DesktopLocalTurnPart, { type: 'text' }> =>
        part.type === 'text')
      .map(part => part.text).join('\n\n');
    // A single plain text part is the plain form: content alone.
    if (turn.parts.length === 1 && turn.parts[0].type === 'text') {
      delete turn.parts;
    } else if (turn.parts.length === 0) {
      delete turn.parts;
    }
  }
  return turns;
}

/** Export rows for a transcript or plain turns: text plus tool
 * call/result lines (docs/specs/session-reliability.md §5). */
function exportMessages(
  source: ReadonlyArray<ModelMessage | DesktopLocalChatMessage>,
): Array<{ role: string; content: string }> {
  return source.map((message) => {
    if (typeof message.content === 'string') {
      return { role: message.role, content: message.content };
    }
    const text = sessionMessageText(message as ModelMessage);
    const rich = (message.content as Array<{ type: string; toolName?: string }>)
      .flatMap((part) => part.type === 'tool-call'
        ? [`[Tool call: ${part.toolName}]`]
        : part.type === 'tool-result'
          ? [`[Tool result: ${part.toolName}]`] : []);
    return {
      role: message.role,
      content: [text, ...rich].filter(Boolean).join('\n\n'),
    };
  });
}

/**
 * Local-only history persistence: reuse the CLI SessionStore so a
 * Desktop local session survives panel close and app restart, in
 * the same ~/.ocean/sessions format. Nothing is uploaded; Gateway
 * sync stays an explicit, separate opt-in.
 *
 * Identity is the session id alone (docs/specs/session-reliability.md): reads never filter by a
 * guessed workspace, the stored workspace is returned with the
 * turns, and saves keep the stored home workspace even when the
 * tool root moved mid-session. One record serves both surfaces
 * (§5): the full transcript is projected for display and carried
 * whole through continuation and save, never downgraded. A
 * missing file is empty history; corrupt files and save failures
 * surface, never masquerade as empty.
 */
async function readLocalHistory(
  store: SessionStore, sessionId: string,
): Promise<{ session: StoredSession; turns: DesktopLocalChatMessage[] }> {
  const session = await store.loadById(sessionId);
  return {
    session,
    turns: projectTurns(session.messages, session.turnSkills),
  };
}

async function saveLocalHistory(
  store: SessionStore, sessionId: string, workspace: string,
  turns: readonly DesktopLocalChatMessage[],
  sideChat?: { parentSessionId: string; additionalDirectories?: string[] },
  workspaceBound = true,
  title?: string,
  /** Full transcript to store (docs/specs/session-reliability.md §5); absent only
   *  for plain sequences reconstructed from turns. */
  messages?: readonly ModelMessage[],
  messageSkills?: ReadonlyArray<string | null>,
): Promise<void> {
  if (turns.length === 0 && !messages?.length) return;
  let homeWorkspace = workspace;
  try {
    const existing = await store.loadById(sessionId);
    // First bound save fixes the home workspace; later saves keep
    // it. A record first saved unbound adopts the folder bound
    // later (docs/specs/session-reliability.md attribution upgrade) instead of keeping the
    // host default root as a fake bound folder.
    homeWorkspace = existing.workspaceBound === false && workspaceBound
      ? workspace
      : existing.workspace;
    if (sideChat && existing.sideChat
        && existing.sideChat.parentSessionId !== sideChat.parentSessionId) {
      throw new Error('Side chat belongs to a different main session.');
    }
    if (!sideChat && existing.sideChat) {
      throw new Error('Session is a side chat of another main session.');
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    store.createDraft(workspace,
      sideChat ? 'Side chat' : 'New session', sessionId);
  }
  const firstUser = turns.find(turn => turn.role === 'user')?.content;
  const stored = messages
    ? structuredClone([...messages])
    : turns.map(turn => ({ role: turn.role, content: turn.content }));
  await store.save(sessionId, homeWorkspace, stored,
    {
      turnSkills: messageSkills
        ? [...messageSkills]
        : turns.map(turn => turn.skillName ?? null),
      workspaceBound,
      ...(sideChat ? {
        sideChat,
        title: title
          ?? firstUser?.trim().split('\n')[0]?.trim().slice(0, 200),
      } : title ? { title } : {}),
    });
}

/** Rewind truncation by user-turn ordinal over the full record
 * (docs/specs/session-reliability.md §5): retained messages keep their tool
 * activity; a failure surfaces instead of silently keeping the
 * truncated sequence. */
async function truncateLocalHistory(
  store: SessionStore | undefined, sessionId: string,
  retainedUserTurns: number,
): Promise<void> {
  if (!store) return;
  const { session } = await readLocalHistory(store, sessionId);
  let userTurns = 0;
  let cut = session.messages.length;
  for (let i = 0; i < session.messages.length; i++) {
    if (session.messages[i].role !== 'user') continue;
    if (userTurns === retainedUserTurns) { cut = i; break; }
    userTurns++;
  }
  await store.save(sessionId, session.workspace,
    session.messages.slice(0, cut),
    { turnSkills: session.turnSkills?.slice(0, cut) });
}

export async function createDesktopLocalRuntime(
  deps: DesktopLocalRuntimeDeps = {},
): Promise<DesktopLocalRuntime> {
  const config = cliConfigFromEnv(deps.env);
  const routing = parseModelRoutingConfig(config.modelRouting);
  const now = deps.now ?? (() => new Date());
  let userId = deps.userId;
  const resolveUserId = async (): Promise<string> => userId ??= await getAutoUserId();
  const router = deps.router ?? createModelRouter(config, {
    preferenceFile: preferencePath(await resolveUserId(), deps.home),
  });
  // Same provider configuration as the agent model: the classifier
  // resolves its model through this router. Workspace runs construct
  // it per run so the settings-file classifier model override reads
  // from that run's policy (the CLI wiring passes
  // () => policy.getClassifierModel() the same way);
  // OCEAN_CLASSIFIER_MODEL is honored inside createCliClassifier.
  let classifierTriggered = false;
  const trackClassify = (base: ClassifyFn): ClassifyFn =>
    async (input, prompt, signal) => {
      classifierTriggered = true;
      return base(input, prompt, signal);
    };
  const classify = trackClassify(deps.classify ?? createCliClassifier(router));
  const runEphemeral = deps.runEphemeral ?? runOceanCoreEphemeral;
  const sessionStore = deps.sessionStore
    ?? (deps.runEphemeral ? undefined
      : new SessionStore(path.join(deps.home ?? homedir(), '.ocean', 'sessions')));
  const defaultWorkspace = deps.workspace ?? process.cwd();
  // Failed local history saves (docs/specs/session-reliability.md): the latest complete turn
  // sequence per session stays here for retry, so a later turn
  // supersedes it without losing the middle turns. The record is
  // persisted beside the session files (docs/specs/session-reliability.md): switching away and
  // back, or restarting the app, reopens with the pending turns
  // and the save-failure banner instead of a stale file. Saves
  // for one session serialize, so a retry and a new turn can
  // never race an older sequence over a newer one.
  interface PendingHistorySave {
    workspace: string;
    turns: DesktopLocalChatMessage[];
    /** Full transcript behind turns (docs/specs/session-reliability.md §5): a retry
     *  stores this whole, never the plain projection. */
    messages?: ModelMessage[];
    messageSkills?: Array<string | null>;
    sideChat?: { parentSessionId: string; additionalDirectories?: string[] };
    workspaceBound: boolean;
    title?: string;
    archivedAt?: string | null;
    pinned?: boolean;
    createdAt?: string;
  }
  const pendingHistorySaves = new Map<string, PendingHistoryRecord>();
  let pendingUnreadableFiles: LocalSessionScan['unreadableFiles'] = [];
  if (sessionStore) {
    try {
      const recovered = await sessionStore.listPendingHistory();
      for (const record of recovered.records) {
        pendingHistorySaves.set(record.sessionId, record);
      }
      pendingUnreadableFiles = recovered.unreadableFiles;
    } catch {
      // Storage itself unreadable: list/read paths surface their
      // own failures; recovery must not block runtime startup.
      pendingUnreadableFiles = [];
    }
  }
  const persistPending = async (
    record: PendingHistoryRecord,
  ): Promise<boolean> => {
    pendingHistorySaves.set(record.sessionId, record);
    try {
      await sessionStore?.writePendingHistory(record);
      return true;
    } catch {
      return false;
    }
  };
  const clearPending = async (sessionId: string): Promise<void> => {
    // A pending record that survives a delete/save would
    // resurrect the session after restart: failure surfaces.
    await sessionStore?.clearPendingHistory(sessionId);
    pendingHistorySaves.delete(sessionId);
  };
  /** Metadata rides the pending record only when no session file
   * exists yet; with a file, the file write is the fact and a
   * failed write must not move list state ahead of it (docs/specs/session-reliability.md). */
  const pendingOnly = async (id: string): Promise<boolean> => {
    if (!sessionStore) return false;
    try {
      return !(await sessionStore.hasSessionFile(id));
    } catch {
      return false;
    }
  };
  const saveChains = new Map<string, Promise<unknown>>();
  const attemptHistorySaveOnce = async (
    sessionId: string,
    pending: PendingHistorySave,
    emit?: (event: DesktopLocalChatEvent) => void,
  ): Promise<boolean> => {
    if (!sessionStore) return true;
    const previous = pendingHistorySaves.get(sessionId);
    // Metadata applied to the pending record (archive/pin/rename
    // while pending-only) survives into this attempt unless the
    // attempt itself carries a newer value.
    pending = {
      ...pending,
      title: pending.title ?? previous?.title,
      archivedAt: pending.archivedAt ?? previous?.archivedAt,
      pinned: pending.pinned ?? previous?.pinned,
      createdAt: pending.createdAt ?? previous?.createdAt,
    };
    try {
      await saveLocalHistory(
        sessionStore, sessionId, pending.workspace, pending.turns,
        pending.sideChat, pending.workspaceBound, pending.title,
        pending.messages, pending.messageSkills);
      // Metadata applied while only the pending record existed
      // lands on the file now (docs/specs/session-reliability.md pending-only archive/pin).
      if (!pending.sideChat) {
        if (pending.archivedAt !== undefined) {
          await sessionStore.setLocalArchived(
            sessionId, pending.archivedAt !== null);
        }
        if (pending.pinned !== undefined) {
          await sessionStore.setLocalPinned(sessionId, pending.pinned);
        }
      }
      // Only the attempt that still owns the pending slot clears
      // it; a newer queued sequence keeps its own record.
      if (pendingHistorySaves.get(sessionId) === previous) {
        const hadPending = pendingHistorySaves.has(sessionId);
        await clearPending(sessionId);
        if (hadPending) emit?.({ type: 'history-saved', sessionId });
      }
      return true;
    } catch (error) {
      const message = error instanceof Error
        ? error.message : 'Local history could not be saved.';
      const stamp = new Date().toISOString();
      const persisted = await persistPending({
        version: 1,
        sessionId,
        workspace: pending.workspace,
        workspaceBound: pending.workspaceBound,
        ...(pending.sideChat ? { sideChat: pending.sideChat } : {}),
        turns: pending.turns,
        ...(pending.messages ? { messages: pending.messages } : {}),
        ...(pending.messageSkills
          ? { messageSkills: pending.messageSkills } : {}),
        message,
        ...(pending.title ? { title: pending.title } : {}),
        ...(pending.archivedAt !== undefined
          ? { archivedAt: pending.archivedAt } : {}),
        ...(pending.pinned !== undefined
          ? { pinned: pending.pinned } : {}),
        createdAt: pending.createdAt ?? previous?.createdAt ?? stamp,
        updatedAt: stamp,
      });
      emit?.({
        type: 'history-save-error', sessionId,
        message: persisted ? message
          : `${message} The pending record itself could not be `
            + 'persisted; retry before restarting the app.',
      });
      return false;
    }
  };
  const attemptHistorySave = (
    sessionId: string,
    pending: PendingHistorySave,
    emit?: (event: DesktopLocalChatEvent) => void,
  ): Promise<boolean> => {
    const run = (saveChains.get(sessionId) ?? Promise.resolve())
      .then(() => attemptHistorySaveOnce(sessionId, pending, emit));
    saveChains.set(sessionId, run.catch(() => undefined));
    return run;
  };
  const pendingTitle = (record: PendingHistoryRecord): string =>
    record.title
    ?? record.turns.find((turn) => turn.role === 'user')
      ?.content.trim().split('\n')[0]?.trim().slice(0, 200)
    ?? 'New session';
  const pendingSummary = (record: PendingHistoryRecord) => ({
    id: record.sessionId,
    title: pendingTitle(record),
    workspacePath: record.workspaceBound ? record.workspace : null,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    messageCount: record.turns.length,
    pinned: record.pinned === true,
    archivedAt: record.archivedAt ?? null,
  });
  const mainPending = (): PendingHistoryRecord[] =>
    [...pendingHistorySaves.values()].filter((record) => !record.sideChat);
  // Turn checkpoint rewind (#5): manifest under ~/.ocean/rewind, file
  // snapshots are the write tools' own ~/.ocean/checkpoints journals.
  let rewindPromise: Promise<LocalRewind> | undefined;
  const rewind = (): Promise<LocalRewind> =>
    rewindPromise ??= resolveUserId().then(
      userId => new LocalRewind(deps.home ?? homedir(), userId));

  /** Session rewind registration from the last turn: the additional
   * roots and effective (worktree) root the writes ran under, so
   * list/preview/apply re-verify under the same authorization
   * instead of overwriting it with an empty one. */
  const rewindSessions = new Map<string, {
    workspace: string;
    effectiveWorkspace?: string;
    additionalDirectories: string[];
  }>();
  /** Re-apply fileCheckpointingEnabled/cleanupPeriodDays per workspace. */
  const configureRewind = async (
    workspace: string,
    extraRoots: readonly string[] = [],
    effectiveWorkspace?: string,
    sessionId?: string,
  ): Promise<LocalRewind> => {
    const store = await rewind();
    if (sessionId) {
      rewindSessions.set(sessionId, {
        workspace,
        effectiveWorkspace,
        additionalDirectories: [...extraRoots],
      });
      while (rewindSessions.size > 128) {
        rewindSessions.delete(
          rewindSessions.keys().next().value as string);
      }
    }
    try {
      const livePolicy = () => new PermissionPolicy(workspace, deps.home, {
        additionalDirectories: [...extraRoots],
      });
      const settings = livePolicy().getRewindSettings();
      store.configure({
        enabled: settings.enabled,
        retentionDays: settings.retentionDays,
      });
      // Re-verification and rollback of outside-workspace checkpoints
      // re-check the same authorization the write ran under, read
      // live: a revoked exact grant or additional directory stops
      // authorizing immediately.
      const authorization = {
        additionalWorkingRoots: () => [
          ...livePolicy().getAdditionalWorkingDirectories().keys(),
        ],
        authorizeExternalEdit: (_lexical: string, resolved: string) => {
          const policy = livePolicy();
          return ['file_write', 'file_edit', 'file_patch', 'NotebookEdit']
            .some(tool => policy.allowsExternalEdit(
              tool, resolved, workspace));
        },
      };
      store.setWorkspaceAuthorization(workspace, authorization);
      if (effectiveWorkspace && effectiveWorkspace !== workspace) {
        store.setWorkspaceAuthorization(effectiveWorkspace, authorization);
      }
    } catch { /* invalid settings deny tools elsewhere; keep defaults */ }
    return store;
  };
  /** Resolve the registration for a rewind read/write: the caller's
   * current additional directories win (revocation is immediate),
   * then the last turn's registration, then persisted side-chat
   * directories and the stored worktree binding. */
  const configureRewindForSession = async (
    sessionId: string,
    workspace: string,
    additionalDirectories?: readonly string[],
  ): Promise<LocalRewind> => {
    const registered = rewindSessions.get(sessionId);
    let extraRoots = additionalDirectories
      ?? registered?.additionalDirectories;
    let effectiveWorkspace = registered?.effectiveWorkspace;
    if ((extraRoots === undefined || effectiveWorkspace === undefined)
        && sessionStore) {
      try {
        const session = await sessionStore.loadById(sessionId);
        extraRoots ??= session.sideChat?.additionalDirectories ?? [];
        effectiveWorkspace ??= session.worktree?.path;
      } catch { /* no persisted session: workspace roots only */ }
    }
    return configureRewind(
      workspace, extraRoots ?? [], effectiveWorkspace, sessionId);
  };

  const classifierStatus = (): DesktopLocalClassifierStatus => ({
    wired: true,
    triggered: classifierTriggered,
  });
  const priceTier = (): PriceTier =>
    routing.peakPricing ? priceTierAt(now()) : 'offPeak';
  // Mirror getModel(): an explicit CLI model selection wins and is never
  // peak-rerouted; otherwise resolveModel applies applyPeakRouting. The
  // router's resolved config carries the provider credential, so project
  // it down to identity fields before anything leaves this process.
  const resolveModel = (modelId?: string): DesktopLocalModelInfo => {
    const resolved = router.resolveModel(
      modelId ?? router.getSelection().model ?? undefined);
    return { id: resolved.id, provider: resolved.provider };
  };
  const statusSandbox = (): DesktopSandboxStatus =>
    desktopSandboxStatus(
      new PermissionPolicy(defaultWorkspace, deps.home),
      defaultWorkspace,
    );

  // One discovery path for the menu and the turn: same roots, same
  // availability gate, so a listed skill is activatable this turn.
  const discoverEnabledSkills = (
    workspace: string,
    additionalDirectories: readonly string[] = [],
  ): { skills: LoadedSkill[]; error?: string } => {
    try {
      return {
        skills: new SkillAvailability(
          discoverSkills(workspace, deps.home, additionalDirectories),
          workspace, deps.home,
        ).enabled,
      };
    } catch (error) {
      // Never silent: callers surface the cause (menu error row, turn
      // failure when a skill was picked, warning otherwise) instead
      // of a misleading empty catalog / "not available".
      return {
        skills: [],
        error: error instanceof Error ? error.message : String(error),
      };
    }
  };
  const invocableSkills = (skills: readonly LoadedSkill[]): LoadedSkill[] =>
    skills.filter(skill => skill.manifest['user-invocable'] !== false
      && !skill.manifest.paths?.length
      && !builtinCommandName('/' + skill.manifest.name));
  // delegate_task is registered by the Core runtime only when
  // subagent definitions exist (reference: Claude Code's Agent tool
  // is a named tool in the tool list); mirror that exact gate so
  // status/started tool surfaces show the capability when present.
  // A load failure is never a silent "unavailable": the cause rides
  // status.delegationError, the started event + a UI warning, and
  // the run audit, with delegate_task absent from every surface.
  const delegationStatus = (
    workspace: string,
  ): { available: boolean; error?: string } => {
    try { return { available: loadSubagents(workspace).length > 0 }; }
    catch (error) {
      return {
        available: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  };

  return {
    classify,
    async listSkills(workspace, additionalDirectories) {
      const root = workspace ?? defaultWorkspace;
      const discovered = discoverEnabledSkills(
        root, additionalDirectories ?? []);
      if (discovered.error) {
        throw new Error(`Skill discovery failed: ${discovered.error}`);
      }
      return invocableSkills(discovered.skills).map(skill => ({
        name: skill.manifest.name,
        description: skill.manifest.description,
        ...(skill.source ? { source: skill.source } : {}),
      }));
    },
    status() {
      const tier = priceTier();
      const delegation = delegationStatus(defaultWorkspace);
      const shared = {
        priceTier: tier,
        classifier: classifierStatus(),
        tools: [...DESKTOP_LOCAL_TOOL_NAMES, 'EnterPlanMode', 'ExitPlanMode', AskUserQuestionTool.name,
          ...(delegation.available ? ['delegate_task'] : [])],
        sandbox: statusSandbox(),
        ...(delegation.error ? { delegationError: delegation.error } : {}),
      };
      try {
        return { model: resolveModel(), ...shared };
      } catch (error) {
        return {
          ...shared,
          error: error instanceof Error ? error.message : 'No local model is configured.',
        };
      }
    },
    async loadHistory(sessionId) {
      if (!sessionStore) {
        return { turns: [], workspacePath: null, exists: false };
      }
      // Pending unsaved turns are the latest complete sequence;
      // they win over the older file until a save lands (docs/specs/session-reliability.md),
      // and the save failure re-surfaces on every reopen.
      const pending = pendingHistorySaves.get(sessionId);
      const saveError = pending
        ? { saveError: pending.message } : {};
      try {
        const { session, turns } = await readLocalHistory(
          sessionStore, sessionId);
        return {
          turns: (pending?.turns as DesktopLocalChatMessage[] | undefined) ?? turns,
          workspacePath: session.workspaceBound === false
            ? (pending?.workspaceBound ? pending.workspace : null)
            : session.workspace,
          exists: true,
          ...saveError,
        };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
          return {
            turns: (pending?.turns as DesktopLocalChatMessage[] | undefined) ?? [],
            workspacePath: pending?.workspaceBound
              ? pending.workspace : null,
            // A pending-only session is a real local session.
            exists: Boolean(pending),
            ...saveError,
          };
        }
        // Corrupt/unsupported file: explicit unreadable form with
        // the pending sequence (if any) still shown, never an
        // empty history and never a silent throw the UI could
        // mistake for a cloud session (docs/specs/session-reliability.md).
        return {
          turns: (pending?.turns as DesktopLocalChatMessage[] | undefined) ?? [],
          workspacePath: pending?.workspaceBound
            ? pending.workspace : null,
          exists: true,
          unreadable: true,
          error: error instanceof Error
            ? error.message : 'Local history could not be read.',
          ...saveError,
        };
      }
    },
    async listLocalSessions() {
      if (!sessionStore) throw new Error('Local session storage unavailable.');
      const scan = await sessionStore.listLocalMainSessions();
      // Pending-only sessions join the list (docs/specs/session-reliability.md): unsaved turns
      // are still a session the user can open, archive or export.
      const byId = new Map(scan.sessions.map((row) => [row.id, row]));
      for (const record of mainPending()) {
        const existing = byId.get(record.sessionId);
        byId.set(record.sessionId, existing
          ? {
              ...existing,
              title: record.title ?? existing.title,
              workspacePath: existing.workspacePath
                ?? (record.workspaceBound ? record.workspace : null),
              updatedAt: record.updatedAt > existing.updatedAt
                ? record.updatedAt : existing.updatedAt,
              messageCount: Math.max(
                existing.messageCount, record.turns.length),
              pinned: record.pinned ?? existing.pinned,
              archivedAt: record.archivedAt !== undefined
                ? record.archivedAt : existing.archivedAt,
            }
          : pendingSummary(record));
      }
      return {
        sessions: [...byId.values()].sort((a, b) =>
          b.updatedAt.localeCompare(a.updatedAt)
          || a.id.localeCompare(b.id)),
        unreadableCount: scan.unreadableCount
          + pendingUnreadableFiles.length,
        sideUnreadableCount: scan.sideUnreadableCount,
        unreadableFiles: [
          ...scan.unreadableFiles, ...pendingUnreadableFiles,
        ].sort((a, b) => a.fileName.localeCompare(b.fileName)),
      };
    },
    async searchLocalSessions(query) {
      if (!sessionStore) throw new Error('Local session storage unavailable.');
      const result = await sessionStore.searchLocalMainSessions(query);
      const needle = query.trim().toLowerCase();
      const hits = new Map(result.hits.map((hit) => [hit.id, hit]));
      let pendingHits = 0;
      for (const record of mainPending()) {
        if (hits.has(record.sessionId)) continue;
        const title = pendingTitle(record);
        const body = record.turns
          .find((turn) => turn.content.toLowerCase().includes(needle));
        if (!title.toLowerCase().includes(needle) && !body) continue;
        pendingHits += 1;
        hits.set(record.sessionId, {
          ...pendingSummary(record),
          snippet: searchSnippet(
            title.toLowerCase().includes(needle)
              ? title : body!.content,
            query.trim()),
          matchIn: title.toLowerCase().includes(needle)
            ? 'title' as const : 'body' as const,
        });
      }
      const merged = [...hits.values()].sort((a, b) =>
        b.updatedAt.localeCompare(a.updatedAt)
        || a.id.localeCompare(b.id));
      return {
        hits: merged.slice(0, 50),
        unreadableCount: result.unreadableCount
          + pendingUnreadableFiles.length,
        sideUnreadableCount: result.sideUnreadableCount,
        unreadableFiles: [
          ...result.unreadableFiles, ...pendingUnreadableFiles,
        ].sort((a, b) => a.fileName.localeCompare(b.fileName)),
        truncated: result.truncated || merged.length > 50
          || (result.truncated && pendingHits > 0),
      };
    },
    async setLocalSessionArchived(id, archived) {
      if (!sessionStore) throw new Error('Local session storage unavailable.');
      const pending = pendingHistorySaves.get(id);
      if (pending && !pending.sideChat && await pendingOnly(id)) {
        await persistPending({
          ...pending,
          archivedAt: archived ? new Date().toISOString() : null,
          updatedAt: new Date().toISOString(),
        });
      }
      const applied = await sessionStore.setLocalArchived(id, archived);
      // Pending-only: the record carries the archive state until
      // a save lands it on the file (docs/specs/session-reliability.md).
      return applied || Boolean(pending && !pending.sideChat);
    },
    async deleteLocalSession(id) {
      if (!sessionStore) throw new Error('Local session storage unavailable.');
      const hadPending = pendingHistorySaves.has(id)
        || [...pendingHistorySaves.values()].some(
          (record) => record.sideChat?.parentSessionId === id);
      const deleted = await sessionStore.deleteLocalMain(id);
      await clearPending(id);
      for (const record of [...pendingHistorySaves.values()]) {
        if (record.sideChat?.parentSessionId === id) {
          await clearPending(record.sessionId);
        }
      }
      return deleted || hadPending;
    },
    async clearLocalSession(id) {
      if (!sessionStore) throw new Error('Local session storage unavailable.');
      const hadPending = pendingHistorySaves.has(id);
      const cleared = await sessionStore.clearLocalMain(id);
      await clearPending(id);
      return cleared || hadPending;
    },
    async renameLocalSession(id, title) {
      if (!sessionStore) throw new Error('Local session storage unavailable.');
      const pending = pendingHistorySaves.get(id);
      if (pending && !pending.sideChat && await pendingOnly(id)) {
        await persistPending({
          ...pending, title: title.trim().slice(0, 200),
          updatedAt: new Date().toISOString(),
        });
      }
      const applied = await sessionStore.renameLocalMain(id, title);
      return applied || Boolean(pending && !pending.sideChat);
    },
    async setLocalSessionPinned(id, pinned) {
      if (!sessionStore) throw new Error('Local session storage unavailable.');
      const pending = pendingHistorySaves.get(id);
      if (pending && !pending.sideChat && await pendingOnly(id)) {
        await persistPending({
          ...pending, pinned,
          updatedAt: new Date().toISOString(),
        });
      }
      const applied = await sessionStore.setLocalPinned(id, pinned);
      return applied || Boolean(pending && !pending.sideChat);
    },
    async exportLocalSession(id) {
      if (!sessionStore) throw new Error('Local session storage unavailable.');
      const pending = pendingHistorySaves.get(id);
      let session: StoredSession;
      try {
        session = await sessionStore.loadById(id);
      } catch (error) {
        // Pending-only session (docs/specs/session-reliability.md): export the pending sequence
        // instead of failing on the missing file.
        if ((error as NodeJS.ErrnoException).code === 'ENOENT'
            && pending && !pending.sideChat) {
          const title = pendingTitle(pending);
          return {
            filename: sessionExportFilename(title, id),
            markdown: sessionExportMarkdown({
              id,
              title,
              createdAt: pending.createdAt,
              updatedAt: pending.updatedAt,
              messages: exportMessages(
                pending.messages ?? (pending.turns as DesktopLocalChatMessage[])),
            }),
          };
        }
        throw error;
      }
      if (session.sideChat || session.subagent) {
        throw new Error('Only a main session can be exported here.');
      }
      // Pending transcript is newer than the file; export that
      // whole (docs/specs/session-reliability.md §5), not the stale saved sequence.
      const exportSource = pending && !pending.sideChat
        ? pending.messages ?? (pending.turns as DesktopLocalChatMessage[]) : session.messages;
      const messages = exportMessages(exportSource);
      return {
        filename: sessionExportFilename(
          pending?.title ?? session.title, session.id),
        markdown: sessionExportMarkdown({
          id: session.id,
          title: pending?.title ?? session.title,
          createdAt: session.createdAt,
          updatedAt: pending?.updatedAt ?? session.updatedAt,
          messages,
        }),
      };
    },
    async retryHistorySave(sessionId) {
      const pending = pendingHistorySaves.get(sessionId);
      if (!pending) return true;
      const saved = await attemptHistorySave(sessionId,
        pending as PendingHistorySave);
      if (!saved) {
        throw new Error('Local history still could not be saved.');
      }
      return true;
    },
    async listSideChats(parentSessionId) {
      if (!sessionStore) return [];
      const rows = await sessionStore.listSideChats(parentSessionId);
      const byId = new Map<string, DesktopLocalSideChat>();
      for (const row of rows) {
        const messages = projectTurns(row.messages, row.turnSkills);
        const pending = pendingHistorySaves.get(row.id);
        byId.set(row.id, {
          id: row.id,
          title: row.title === 'Side chat' ? '' : row.title,
          messages: (pending?.turns as DesktopLocalChatMessage[] | undefined) ?? messages,
          ...(pending ? { saveError: pending.message } : {}),
          additionalDirectories:
            row.sideChat?.additionalDirectories ?? [],
          createdAt: row.createdAt,
          updatedAt: pending?.updatedAt ?? row.updatedAt,
        });
      }
      // Pending-only side chats survive restart in the list with
      // their save failure visible (docs/specs/session-reliability.md).
      for (const record of pendingHistorySaves.values()) {
        if (record.sideChat?.parentSessionId !== parentSessionId
            || byId.has(record.sessionId)) continue;
        byId.set(record.sessionId, {
          id: record.sessionId,
          title: record.title ?? '',
          messages: record.turns as DesktopLocalChatMessage[],
          saveError: record.message,
          additionalDirectories:
            record.sideChat.additionalDirectories ?? [],
          createdAt: record.createdAt,
          updatedAt: record.updatedAt,
        });
      }
      return [...byId.values()].sort((a, b) =>
        a.createdAt.localeCompare(b.createdAt)
        || a.id.localeCompare(b.id));
    },
    async deleteSideChat(id, parentSessionId) {
      if (!sessionStore) throw new Error('Local session storage unavailable.');
      const pending = pendingHistorySaves.get(id);
      const deleted = await sessionStore.deleteSideChat(id, parentSessionId)
        .catch((error: unknown) => {
          // Pending-only side chat: no file yet, deleting the
          // pending record is the delete.
          if (pending?.sideChat?.parentSessionId === parentSessionId) {
            return false;
          }
          throw error;
        });
      if (pending?.sideChat?.parentSessionId === parentSessionId) {
        await clearPending(id);
        return true;
      }
      return deleted;
    },
    async clearSideChat(id, parentSessionId) {
      if (!sessionStore) throw new Error('Local session storage unavailable.');
      const cleared = await sessionStore.clearSideChat(id, parentSessionId);
      const pending = pendingHistorySaves.get(id);
      if (pending?.sideChat?.parentSessionId === parentSessionId) {
        await clearPending(id);
        return true;
      }
      return cleared;
    },
    async updateSideChatDirectories(id, parentSessionId, directories) {
      if (!sessionStore) throw new Error('Local session storage unavailable.');
      return sessionStore.updateSideChatDirectories(
        id, parentSessionId, directories);
    },
    async listRewind(sessionId, workspace, additionalDirectories) {
      return (await configureRewindForSession(
        sessionId, workspace, additionalDirectories))
        .list(sessionId, workspace);
    },
    async previewRewind(sessionId, workspace, target, additionalDirectories) {
      const store = await configureRewindForSession(
        sessionId, workspace, additionalDirectories);
      return 'turnIndex' in target
        ? store.previewTurn(sessionId, workspace, target.turnIndex)
        : store.previewCheckpoint(sessionId, workspace, target.checkpointId);
    },
    async applyRewind(sessionId, workspace, target, additionalDirectories) {
      const store = await configureRewindForSession(
        sessionId, workspace, additionalDirectories);
      if (!('turnIndex' in target)) {
        return store.applyCheckpoint(sessionId, workspace, target.checkpointId);
      }
      // Fork semantics: files roll back to before the target turn and
      // stored history truncates at that turn, leaving a fork marker.
      // applyTurn previews first, so a conflict touches neither files
      // nor history; history truncation happens only after it returns.
      const mode = target.mode ?? 'both';
      const turns = sessionStore
        ? (await readLocalHistory(sessionStore, sessionId)).turns
        : [];
      let userTurns = 0;
      let retained = turns.length;
      for (let i = 0; i < turns.length; i++) {
        if (turns[i].role !== 'user') continue;
        if (userTurns === target.turnIndex) { retained = i; break; }
        userTurns++;
      }
      const result = await store.applyTurn({
        sessionId, workspace, turnIndex: target.turnIndex,
        retainedTurns: retained, mode,
      });
      if (result.conversationTruncated) {
        await truncateLocalHistory(
          sessionStore, sessionId, target.turnIndex);
        // A pending unsaved sequence would resurrect the truncated
        // turns on reopen; the truncation is the newer fact.
        if (pendingHistorySaves.has(sessionId)) {
          await clearPending(sessionId);
        }
        return { ...result, retainedTurns: retained };
      }
      return result;
    },
    async workspaceTrust(workspacePath, confirm) {
      if (!path.isAbsolute(workspacePath)) {
        throw new Error('Local workspace path must be absolute.');
      }
      const info = await stat(workspacePath).catch(() => undefined);
      if (!info?.isDirectory()) {
        throw new Error('Local workspace path does not exist or is not a directory.');
      }
      const home = deps.home ?? homedir();
      if (isPathTrusted(workspacePath, home)) {
        return { trusted: true, path: workspacePath };
      }
      if (!confirm) return { trusted: false, path: workspacePath };
      // The renderer dialog is the human consent surface; recording
      // it here keeps one trust store shared with the CLI.
      await ensureWorkspaceTrust(workspacePath, async () => true, home);
      return { trusted: true, path: workspacePath };
    },
    async getMemorySensitiveTopics() {
      // Same policy construction as status/rewind settings reads: the
      // opt-in lives in the user layer, workspace layers are stripped.
      const policy = new PermissionPolicy(defaultWorkspace, deps.home);
      return { enabled: policy.getMemorySensitiveTopicsEnabled() };
    },
    async setMemorySensitiveTopics(enabled) {
      const policy = new PermissionPolicy(defaultWorkspace, deps.home);
      return { enabled: await policy.setMemorySensitiveTopicsEnabled(enabled) };
    },
    async runChat(input, onEvent, signal) {
      const emit = (event: DesktopLocalChatEvent) => {
        try { onEvent(event); } catch { /* a broken event sink must not fail the run */ }
      };
      let mcpManager: McpClientManager | undefined;
      try {
        if (!input.prompt?.trim()) throw new Error('A local chat prompt is required.');
        if (input.parentSessionId !== undefined
            && (!input.sessionId
              || input.sessionId === input.parentSessionId)) {
          throw new Error(
            'A side chat turn needs its own session id and a main session id.');
        }
        const sideChat = input.parentSessionId !== undefined
          ? {
              parentSessionId: input.parentSessionId,
              additionalDirectories: input.additionalDirectories
                ? [...input.additionalDirectories] : undefined,
            }
          : undefined;
        const model = resolveModel(input.modelId);
        const tier = priceTier();
        const sessionId = input.sessionId || randomUUID();

        let workspace = defaultWorkspace;
        let tools: Record<string, any> = {};
        let authorization: ToolAuthorization = denyAllAuthorization;
        let systemPrompt = CONVERSATION_SYSTEM_PROMPT;
        let sandbox = statusSandbox();
        let permissionMode: PermissionMode | undefined;
        let worktree: DesktopWorktreeInfo | undefined;
        let sessionWorkspace = defaultWorkspace;
        let skills: LoadedSkill[] = [];
        let sessionAdditionalDirectories: string[] = [];
        let agentMcpHost: ReturnType<typeof createAgentMcpHost> | undefined;
        // A skill pick or the web-search toggle without a bound folder
        // still runs for real (cloud parity): discovery/policy bind to
        // the host default workspace, but the tool surface below is
        // restricted to activate_skill + web tools, so no file/shell
        // access widens silently.
        const restrictedTools = input.workspace === undefined
          && (input.skillName !== undefined || input.webSearch === true
            || input.knowledge === true);
        const toolWorkspace = input.workspace
          ?? (restrictedTools ? defaultWorkspace : undefined);

        if (toolWorkspace !== undefined) {
          if (!path.isAbsolute(toolWorkspace)) {
            throw new Error('Local workspace path must be absolute.');
          }
          const info = await stat(toolWorkspace).catch(() => undefined);
          if (!info?.isDirectory()) {
            throw new Error('Local workspace path does not exist or is not a directory.');
          }
          workspace = toolWorkspace;
          sessionWorkspace = toolWorkspace;
          // Entry 7: additional directories are validated like the
          // primary (absolute, existing directory), deduplicated and
          // capped; they join the policy, tools and skill discovery
          // for this run, so adding/removing one mid-session takes
          // effect on the next turn with rules reloaded.
          const additionalDirectories: string[] = [];
          for (const directory of restrictedTools ? [] : input.additionalDirectories ?? []) {
            if (additionalDirectories.length >= 16) break;
            if (!path.isAbsolute(directory)
                || directory === sessionWorkspace
                || additionalDirectories.includes(directory)) continue;
            const dirInfo = await stat(directory).catch(() => undefined);
            if (dirInfo?.isDirectory()) additionalDirectories.push(directory);
          }
          sessionAdditionalDirectories = additionalDirectories;
          if (!restrictedTools && input.branch !== undefined) {
            if (input.worktree) {
              worktree = await ensureDesktopWorktree({
                workspace, sessionId, env: deps.env,
                baseBranch: input.branch,
              });
              workspace = worktree.path;
            } else {
              // Base the session on the picked branch in place; a
              // dirty/conflicting switch throws here, before any
              // tool or model runs, never a silent fallback.
              await switchDesktopBranch({
                workspace, branch: input.branch,
              });
            }
          } else if (input.worktree && !restrictedTools) {
            worktree = await ensureDesktopWorktree({
              workspace, sessionId, env: deps.env,
            });
            workspace = worktree.path;
          }
          const policy = new PermissionPolicy(workspace, deps.home, {
            mode: input.permissionMode,
            sessionId,
            additionalDirectories: sessionAdditionalDirectories,
            onClassifierAudit: record => emit({ type: 'classifier', record }),
          });
          permissionMode = policy.getSelectedMode();
          sandbox = desktopSandboxStatus(policy, workspace);
          // A6: same skill discovery + availability gate as the CLI.
          // A broken skill directory must not fail the run, but it is
          // never silent: a picked skill fails with the cause, an
          // unpicked turn carries a visible warning.
          const discovered = discoverEnabledSkills(
            workspace, sessionAdditionalDirectories);
          skills = discovered.skills;
          if (discovered.error && input.skillName === undefined) {
            emit({
              type: 'warning',
              message: `Skill discovery failed: ${discovered.error}`,
            });
          }
          if (input.skillName !== undefined
              && !invocableSkills(skills).some(
                skill => skill.manifest.name === input.skillName)) {
            throw new Error(discovered.error
              ? `Skill "${input.skillName}" could not be loaded: skill discovery failed: ${discovered.error}`
              : `Skill "${input.skillName}" is not available in this workspace.`);
          }
          // A6: MCP direct connection, same config/trust rules as the
          // CLI (only trusted, explicitly enabled servers connect).
          // Connection failure degrades to no MCP tools, never a
          // failed run; the manager disconnects when the run settles.
          try {
            if (restrictedTools) throw new Error('restricted surface');
            mcpManager = new McpClientManager({ workspacePath: workspace }, undefined, deps.home);
            await mcpManager.loadConfig();
            await mcpManager.connectAll();
          } catch {
            await mcpManager?.disconnectAll().catch(() => undefined);
            mcpManager = undefined;
          }
          const toolsInput = {
            workspace,
            sessionId,
            userId: await resolveUserId(),
            policy,
            signal,
            skills,
            mcpManager,
            additionalDirectories: sessionAdditionalDirectories,
          };
          const localTools = await createDesktopLocalTools(toolsInput);
          agentMcpHost = createAgentMcpHost(desktopToolContext(toolsInput));
          // Plan lifecycle (batch C): same Core host the CLI spec binds,
          // so local Plan review renders PlanReviewCard in the message
          // flow instead of the old side-pane plan status.
          const planSignal = signal ?? new AbortController().signal;
          const planRoot = path.join(deps.home ?? homedir(), '.ocean');
          await mkdir(planRoot, { recursive: true, mode: 0o700 });
          const planFile = new PlanFile(planRoot, sessionId, workspace);
          const planHost = createInteractivePlanModeTools({
            planFile, policy, sessionId,
            currentSessionId: () => sessionId, signal: planSignal,
          });
          let pendingPlanMode: PermissionMode | undefined;
          const exitPlan = planHost.tools.ExitPlanMode;
          // A6: AskUserQuestion through the same Core interactive host
          // the CLI binds; answers arrive on the approval channel and
          // are receipt-bound to the exact invocation.
          const questions = createInteractiveAskUserQuestionTool({
            policy: {
              evaluate: (name, args) => policy.evaluate(name, args),
              getPolicyVersion: () => policy.getPolicyVersion(),
              getMode: () => policy.getSelectedMode(),
              getAutoPolicies: () => policy.getAutoPolicies(),
            },
            sessionId,
            currentSessionId: () => sessionId,
            signal: planSignal,
          });
          tools = {
            ...bindPlanFileTools(localTools, {
              file: planFile, policy, sessionId,
              currentSessionId: () => sessionId, signal: planSignal,
            }),
            EnterPlanMode: planHost.tools.EnterPlanMode,
            [AskUserQuestionTool.name]: questions.tool,
            ExitPlanMode: {
              ...exitPlan,
              execute: async (toolInput: unknown, call: { toolCallId?: string }) => {
                const result = await exitPlan.execute(toolInput, call);
                // Apply the approval card's execution-mode choice only
                // after the transition settles (version checks above).
                const chosenMode = pendingPlanMode;
                pendingPlanMode = undefined;
                if (chosenMode) {
                  const data = result && typeof result === 'object'
                      && 'data' in result
                      && result.data && typeof result.data === 'object'
                    ? result.data as Record<string, unknown>
                    : undefined;
                  if (!data) {
                    // Never silent: the exit did not settle (no data),
                    // so the chosen execution mode was not applied.
                    // Warn in the flow, tell the model in the result,
                    // and keep the previous permission mode in force.
                    const detail = result && typeof result === 'object'
                        && typeof (result as { error?: unknown }).error === 'string'
                      ? ` (${(result as { error: string }).error})` : '';
                    const message = 'Plan exit did not complete'
                      + `${detail}, so switching to ${chosenMode} mode `
                      + 'was not applied. The previous permission mode '
                      + 'remains in effect.';
                    emit({ type: 'warning', message });
                    if (result && typeof result === 'object') {
                      const record = result as Record<string, unknown>;
                      record.warning = message;
                      if (typeof record.error === 'string') {
                        record.error = `${record.error}\n${message}`;
                      }
                      return record;
                    }
                    return { error: message, warning: message };
                  }
                  try {
                    policy.applySessionUpdates([{
                      type: 'setMode', mode: chosenMode, destination: 'session',
                    }]);
                  } catch (error) {
                    // Never silent: the plan exited but the chosen
                    // execution mode did not apply. Warn the user in
                    // the flow and tell the model in the tool result;
                    // the current mode stays in force.
                    const message = `Plan approved, but switching to ${chosenMode} mode failed: `
                      + (error instanceof Error ? error.message : String(error))
                      + '. The previous permission mode remains in effect.';
                    emit({ type: 'warning', message });
                    data.warning = message;
                    if (typeof data.message === 'string') {
                      data.message = `${data.message}\n${message}`;
                    }
                  }
                }
                return result;
              },
            },
          };
          // Composer web-search toggle (issue 11, same semantics as
          // cloud): explicit off removes the web tools from this
          // turn (the model cannot call what is not registered); on
          // keeps web_fetch and, when configured, web_search. The
          // restricted no-folder surface keeps only skill activation
          // + AskUserQuestion, plus web tools only when the toggle
          // is explicitly on — picking a skill alone (toggle off or
          // absent) never retains them silently.
          if (input.webSearch === false
              || (restrictedTools && input.webSearch !== true)) {
            delete tools.web_fetch;
            delete tools.web_search;
          }
          if (input.knowledge === true) {
            if (!deps.knowledgeSearch) {
              throw new Error(
                'Knowledge base is on, but the Gateway connection for '
                + 'retrieval is not established yet. Wait for the host '
                + 'to connect, or turn knowledge off for this turn.',
              );
            }
            const knowledgeSearch = deps.knowledgeSearch;
            tools.rag_search = {
              description:
                '在 Ocean 知识库中搜索相关文档。适用于回答业务规则、系统使用说明、内部规范等问题；结果带标题与原文片段，引用时注明来源。',
              inputSchema: z.object({
                query: z.string().trim().min(1).max(2000),
                limit: z.number().int().min(1).max(20).default(5),
              }),
              execute: async (toolInput: { query: string; limit?: number }) =>
                knowledgeSearch(toolInput.query, toolInput.limit ?? 5, signal, {
                  // Stamp the turn surface: a workspace-bound local
                  // turn is a work turn, a folder-less local chat is
                  // the main dialogue; side chats never read memory.
                  // Global pause is re-checked server-side.
                  memoryDomain: restrictedTools ? 'chat' : 'work',
                  memoryEnabled: input.parentSessionId === undefined
                    && input.memoryEnabled !== false,
                }),
            };
          }
          if (restrictedTools) {
            const keep = new Set([
              'activate_skill', 'web_fetch', 'web_search', 'rag_search',
              AskUserQuestionTool.name,
            ]);
            for (const name of Object.keys(tools)) {
              if (!keep.has(name)) delete tools[name];
            }
          }
          authorization = createCliToolAuthorization(
            policy,
            async context => {
              if (!input.approve) return false;
              const requestPattern = preciseAllowRulePattern(context.toolName, context.input);
              const requestShellOrFile = ['bash', 'powershell', 'file_read', 'file_write',
                'file_edit', 'file_patch', 'NotebookRead', 'NotebookEdit']
                .includes(context.toolName);
              const request: DesktopLocalApprovalRequest = {
                approvalId: randomUUID(),
                toolName: context.toolName,
                input: transportInput(context.input),
                ...(workspace ? { workspacePath: workspace } : {}),
                ...(requestPattern && !(requestShellOrFile && isArgsHashRulePattern(requestPattern))
                  ? { rulePattern: requestPattern } : {}),
                ...(context.classifierNotice
                  ? { classifierNotice: context.classifierNotice } : {}),
                ...(context.permissionNotice
                  ? { permissionNotice: context.permissionNotice } : {}),
              };
              const review = context.toolName === 'ExitPlanMode'
                ? planHost.reviewPlan() : undefined;
              if (review) {
                request.planReview = {
                  text: review.content,
                  digest: reviewDigest(context.runId, context.invocationId, review.content),
                };
              }
              emit({ type: 'approval-request', ...request });
              let response: DesktopLocalApprovalResponse;
              try {
                response = await input.approve(request);
              } catch {
                return false;
              }
              if (!response.approved) {
                return response.feedback
                  ? { kind: 'explicit_denial' as const, feedback: response.feedback }
                  : false;
              }
              if (context.toolName === AskUserQuestionTool.name) {
                // No answer, no execution: the receipt binds the
                // user's actual response to this exact invocation.
                if (context.skillApprovalContext || response.ruleScope
                    || !questions.recordAnswer(
                      context,
                      policy.getPolicyVersion(context.toolName),
                      response.inquiryResponse,
                    )) return false;
                return true;
              }
              if (response.mode && !isPlanModeTool(context.toolName)
                  && context.toolName !== AskUserQuestionTool.name) {
                // Approve and switch tier: applies to this session now;
                // the approval itself authorizes the current call.
                const chosenMode = response.mode;
                return {
                  kind: 'permission_update_allow' as const,
                  apply: async () => {
                    try {
                      policy.applySessionUpdates([{
                        type: 'setMode', mode: chosenMode, destination: 'session',
                      }]);
                    } catch (error) {
                      emit({ type: 'warning', message:
                        'Approved, but switching the permission tier failed: '
                        + (error instanceof Error ? error.message : String(error))
                        + '. The previous tier remains in effect.' });
                    }
                  },
                };
              }
              if (response.ruleScope && !isPlanModeTool(context.toolName)) {
                // Always-allow writes a precise allow rule for this exact
                // operation (A8: exact command / path / git action, else
                // an argsHash pin — never the whole tool name). The write
                // rides permission_update_allow so the runtime re-checks
                // the policy version, applies the rule, and re-evaluates
                // this call under it; an inexpressible operation denies
                // rather than silently downgrading to allow-once or
                // widening to the tool.
                const pattern = preciseAllowRulePattern(context.toolName, context.input);
                const shellOrFile = ['bash', 'powershell', 'file_read', 'file_write',
                  'file_edit', 'file_patch', 'NotebookRead', 'NotebookEdit']
                  .includes(context.toolName);
                // Shell/file gates key on command/path specifiers; an
                // argsHash pin would not be honored there, so fail closed.
                if (!pattern || (shellOrFile && isArgsHashRulePattern(pattern))) {
                  return { kind: 'explicit_denial' as const, feedback:
                    'This operation cannot be saved as a precise allow rule, so it was not executed. Ask the user to allow it once instead.' };
                }
                const ruleScope = response.ruleScope;
                return {
                  kind: 'permission_update_allow' as const,
                  apply: async () => {
                    if (ruleScope === 'session') {
                      policy.applySessionUpdates([{
                        type: 'addRules', destination: 'session',
                        behavior: 'allow',
                        rules: [permissionRuleValueFromString(pattern)],
                      }]);
                    } else {
                      await policy.editPanelRule(
                        'addRules', 'allow', pattern,
                        'localSettings', policy.getPolicyVersion());
                    }
                  },
                };
              }
              if (isPlanModeTool(context.toolName)) {
                const recorded = context.toolName === 'ExitPlanMode'
                  ? planHost.recordApproval(
                      context, policy.getPolicyVersion(context.toolName), review,
                      response.feedback ? {
                        status: 'answered',
                        answers: {
                          decision: 'revise',
                          digest: request.planReview?.digest,
                          feedback: response.feedback,
                        },
                      } : undefined)
                  : planHost.recordApproval(
                      context, policy.getPolicyVersion(context.toolName));
                if (!recorded) return false;
                if (context.toolName === 'ExitPlanMode' && !response.feedback) {
                  pendingPlanMode = response.mode;
                }
              }
              return true;
            },
            tools,
            undefined,
            {
              classify: trackClassify(
                deps.classify
                  ?? createCliClassifier(router, () => policy.getClassifierModel()),
              ),
              userRequest: () => input.prompt,
            },
          );
          // Side chats never read or write memory (docs/specs/workspace-panels.md),
          // same rule as the cloud surface.
          if (sideChat) delete tools.project_memory;
          // Recall project memory only when policy allows listing it
          // (same gate as the CLI system prompt).
          let projectMemory: Array<{ key: string; text: string }> = [];
          try {
            if (!sideChat
                && policy.evaluate('project_memory', { action: 'list' }) === 'allow') {
              projectMemory = readProjectMemory(workspace, deps.home);
            }
          } catch { /* unreadable memory never fails the run */ }
          const memoryWriteGuidance = 'project_memory' in tools
            && policy.evaluate('project_memory', { action: 'save', key: 'probe', text: 'probe' }) !== 'deny';
          systemPrompt = restrictedTools
            ? [
                'You are Ocean, running locally in Ocean Desktop.',
                'Answer in the user\'s language, concisely and directly.',
                'No workspace folder is bound to this session: you cannot read or modify files or run commands.',
                // Issue 11: the restricted prompt always states the
                // web toggle state, matching the tool surface above
                // (on = web tools registered, off/absent = removed).
                input.webSearch === true
                  ? 'Web search is on for this turn: web_fetch (and web_search when registered) may be used.'
                  : 'Web search is off for this turn: no web tools are available, so do not claim to browse or fetch pages.',
                ...(skills.length ? [buildCatalogXml(skills).trimEnd()] : []),
              ].join('\n')
            : workspaceSystemPrompt(workspace, sandbox, sessionAdditionalDirectories, projectMemory, skills, memoryWriteGuidance, policy.getMemorySensitiveTopicsEnabled());
        }

        // One delegation verdict for the started surface, the UI
        // warning, the audit record and the Core runtime gate below:
        // a load failure removes delegate_task everywhere and says
        // why, instead of the runtime re-loading and failing the run
        // (or silently degrading) after started claimed a surface.
        const delegation: { available: boolean; error?: string } =
          !restrictedTools && toolWorkspace !== undefined
            ? delegationStatus(workspace)
            : { available: false };
        if (delegation.error) {
          emit({
            type: 'warning',
            message: 'Subagent definitions could not be loaded, so '
              + `delegate_task is unavailable this turn: ${delegation.error}`,
          });
        }
        emit({
          type: 'started',
          model,
          priceTier: tier,
          classifier: classifierStatus(),
          tools: [
            ...Object.keys(tools),
            // Registered inside the Core runtime when definitions
            // exist; list it so UI/audit see the capability surface.
            ...(!('delegate_task' in tools) && delegation.available
              ? ['delegate_task'] : []),
          ],
          sandbox,
          ...(permissionMode ? { permissionMode } : {}),
          ...(worktree ? { worktree } : {}),
          ...(delegation.error
            ? { delegationError: delegation.error } : {}),
        });
        const toolPaths = new Map<string, string>();
        // History by id alone (docs/specs/session-reliability.md): a corrupt transcript
        // refuses the turn explicitly instead of running on a
        // guessed empty history and overwriting it afterwards.
        // A rich transcript continues whole (§5): the full stored
        // record is the model context, never a text downgrade.
        let stored: Awaited<ReturnType<typeof readLocalHistory>> | undefined;
        if (sessionStore) {
          try {
            stored = await readLocalHistory(sessionStore, sessionId);
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
              throw new Error(
                'Local history could not be read: '
                + (error instanceof Error ? error.message : String(error))
                + ' Nothing was sent.');
            }
          }
        }
        const pendingRecord = pendingHistorySaves.get(sessionId);
        const priorMessages: ModelMessage[] = pendingRecord?.messages?.length
          ? structuredClone(pendingRecord.messages)
          : stored?.session.messages.length
            ? structuredClone(stored.session.messages)
            : pendingRecord?.turns.length
              ? pendingRecord.turns.map(turn => ({
                  role: turn.role, content: turn.content }))
              : (input.history ?? []).map(turn => ({
                  role: turn.role, content: turn.content }));
        const priorSkills: Array<string | null> =
          pendingRecord?.messageSkills
          ?? stored?.session.turnSkills
          ?? priorMessages.map((_, index) =>
            (pendingRecord?.turns ?? input.history ?? [])[index]
              ?.skillName ?? null);
        const priorTurns = projectTurns(priorMessages, priorSkills);
        const history: ModelMessage[] = priorMessages;
        // Open this turn's checkpoint record before the run (issue 4);
        // the write tools snapshot each file's pre-turn content as they
        // first touch it, and recordCheckpoint links those journals.
        // Capture failure is never silent: it emits a non-blocking
        // rewind-warning and the turn is marked No code restore.
        const turnIndex = priorTurns.filter(turn => turn.role === 'user').length;
        const checkpointRecords: Promise<unknown>[] = [];
        const warnCapture = (outcome: { status: string; error?: string }) => {
          // One banner per turn (docs/specs/permissions-and-approval.md): every failure
          // outcome is emitted and the surface folds by turnIndex,
          // so a later partial/failed status updates the same
          // banner instead of stacking or going stale.
          if (outcome.status === 'captured') return;
          emit({
            type: 'rewind-warning',
            turnIndex,
            status: outcome.status === 'partial' ? 'partial' : 'failed',
            message: outcome.error
              ?? 'Checkpoint capture failed; this turn has no code restore.',
          });
        };
        if (input.workspace !== undefined) {
          const store = await configureRewind(
            sessionWorkspace, sessionAdditionalDirectories, workspace,
            sessionId);
          warnCapture(await store.beginTurn({
            sessionId,
            workspace: sessionWorkspace,
            effectiveWorkspace: workspace,
            turnIndex,
            prompt: input.prompt,
          }));
        }
        // Entry 7: attachments inline into this turn's user content
        // (image/PDF parts, extracted text, explicit notes). @
        // references read host-side, confined to the session roots.
        const attachmentParts = await resolveLocalAttachments(
          input.attachments,
          input.workspace !== undefined
            ? [sessionWorkspace, ...sessionAdditionalDirectories]
            : [],
        );
        // Skill pick rides the manual-invocation channel: the Core
        // runtime deterministically runs activate_skill for a leading
        // /<name> before the model. Stored history keeps the user's
        // original text (historyPrompt below), not the prefix.
        const effectivePrompt = input.skillName !== undefined
          ? `/${input.skillName} ${input.prompt}` : input.prompt;
        const promptContent = attachmentParts.length
          ? [{ type: 'text' as const, text: effectivePrompt }, ...attachmentParts]
          : effectivePrompt;
        const historyPrompt = input.prompt
          + localAttachmentSummary(input.attachments);
        // The engine publishes the whole transcript as it grows;
        // the last publication is what lands back in the record
        // (docs/specs/session-reliability.md §5), tool activity included.
        let capturedTranscript: ModelMessage[] | undefined;
        let measuredUsage:
          { inputTokens: number; outputTokens?: number } | undefined;
        let result;
        try {
          result = await runEphemeral({
          sessionId,
          prompt: promptContent,
          history,
          workspace,
          model: router.getModel(input.modelId, 'agent', input.reasoningEffort),
          systemPrompt,
          tools,
          // Policy/approval denials settle as tool results the model can
          // react to instead of crashing the local run.
          reportPolicyDenials: true,
          authorization,
          // A6: skill catalog/activation and subagent delegation ride
          // the same Core local runtime the CLI uses; child tool calls
          // re-enter this run's authorization chain. delegate_task is
          // registered by the runtime when subagent definitions exist.
          ...(toolWorkspace !== undefined
            ? restrictedTools
              ? { skills }
              : {
                  skills,
                  // Load failure already warned above; do not hand
                  // the Core runtime a delegation gate that re-loads
                  // and throws mid-run.
                  ...(delegation.error ? {} : { delegation: {} }),
                  agentMcpHost,
                }
            : {}),
          completion: {
            verify: async (_messages, text) => text.trim() ? ['Local chat reply verified'] : [],
            onIncomplete: async () => ({
              role: 'user' as const,
              content: 'Please answer the previous message directly.',
            }),
          },
          streaming: true,
          onTranscript: (messages) => {
            capturedTranscript = structuredClone([...messages]);
          },
          onContextUsage: (usage) => { measuredUsage = usage; },
          maxSteps: toolWorkspace !== undefined ? 50 : 8,
          onText: delta => { if (delta) emit({ type: 'text', delta }); },
          // Reasoning reaches the app like text does; otherwise a turn shows
          // its thinking only after a reload, when the stored record is read
          // back — the live view and the reopened one must agree.
          onReasoning: delta => { if (delta) emit({ type: 'reasoning', delta }); },
          onToolCall: (name, toolInput, toolCallId) => {
            const rawPath = (toolInput as { path?: unknown; file_path?: unknown } | null)?.path
              ?? (toolInput as { file_path?: unknown } | null)?.file_path;
            if (toolCallId && typeof rawPath === 'string') {
              toolPaths.set(toolCallId, path.isAbsolute(rawPath)
                ? path.relative(workspace, rawPath) : rawPath);
            }
            if ((name === 'bash' || name === 'powershell')
              && input.workspace !== undefined) {
              // Shell changes are outside the journal (strict scope);
              // mark the turn so the rewind menu states it plainly.
              checkpointRecords.push(rewind().then(store =>
                store.markShellUsed({
                  sessionId, workspace: sessionWorkspace, turnIndex,
                })));
            }
            // Same display fields as the stored turn projection below: one
            // whitelist for both, so a live call and its reopened history can
            // never disagree about what the transcript shows.
            const displayInput = toolDisplayInput(toolInput);
            emit({ type: 'tool', name, phase: 'call', toolCallId,
              ...(displayInput ? { input: displayInput } : {}) });
          },
          onToolResult: (name, toolResult, toolCallId) => {
            const record = toolResult as { error?: unknown; success?: unknown } | null;
            const structuredDiff = structuredDiffOf(toolResult);
            const rawCheckpointId = (toolResult as {
              data?: { checkpointId?: unknown };
            } | null)?.data?.checkpointId;
            const checkpointId = typeof rawCheckpointId === 'string'
              && /^[a-f0-9-]{36}$/.test(rawCheckpointId) ? rawCheckpointId : undefined;
            if (checkpointId && input.workspace !== undefined) {
              checkpointRecords.push(rewind()
                .then(store => store.recordCheckpoint({
                  sessionId,
                  workspace: sessionWorkspace,
                  turnIndex,
                  checkpointId,
                  filePath: toolCallId ? toolPaths.get(toolCallId) : undefined,
                }))
                .then(warnCapture)
                .catch(error => warnCapture({
                  status: 'failed',
                  error: 'Checkpoint could not be recorded: '
                    + (error instanceof Error ? error.message : String(error)),
                })));
            }
            // Sensitive-topic memory save: visible in the flow, same
            // notice as the cloud data-memory chunk. No content echoed.
            const memoryResult = (record as {
              saved?: unknown; sensitiveTopic?: unknown;
              data?: { saved?: unknown; sensitiveTopic?: unknown };
            } | null);
            if (name === 'project_memory'
                && (memoryResult?.saved === true
                  || memoryResult?.data?.saved === true)
                && (memoryResult?.sensitiveTopic === true
                  || memoryResult?.data?.sensitiveTopic === true)) {
              emit({
                type: 'warning',
                message: 'Saved a sensitive-topic memory. '
                  + 'View or delete it in Settings - Memory.',
              });
            }
            const ok = !record?.error && record?.success !== false;
            // A failed call's text is its failure reason, which the row
            // already shows: repeating it as output would print it twice.
            const output = ok ? toolOutputText(toolResult) : undefined;
            emit({
              type: 'tool',
              name,
              phase: 'result',
              toolCallId,
              ok,
              ...(output !== undefined ? { output } : {}),
              ...toolResultMarks(toolResult),
              ...(toolCallId && toolPaths.has(toolCallId)
                ? { path: toolPaths.get(toolCallId) } : {}),
              ...(structuredDiff !== undefined ? { structuredDiff } : {}),
              ...(checkpointId ? { checkpointId } : {}),
              ...(typeof record?.error === 'string' && record.error
                ? { error: record.error.slice(0, 1000) } : {}),
            });
          },
          signal,
          });
        } catch (error) {
          await Promise.all(checkpointRecords);
          // Failed/cancelled turn: keep the user prompt only, no
          // unpaired tool calls in the record (§5).
          const failedMessages: ModelMessage[] = [...priorMessages,
            { role: 'user', content: historyPrompt }];
          const failedSkills = [...priorSkills, input.skillName ?? null];
          await attemptHistorySave(sessionId, {
            workspace: sessionWorkspace,
            turns: projectTurns(failedMessages, failedSkills),
            messages: failedMessages,
            messageSkills: failedSkills,
            sideChat,
            workspaceBound: input.workspace !== undefined,
          }, emit);
          throw error;
        }
        await Promise.all(checkpointRecords);
        const finalMessages: ModelMessage[] =
          capturedTranscript && capturedTranscript.length > history.length
            ? capturedTranscript.map((message, index) =>
                index === history.length
                  ? { role: 'user' as const, content: historyPrompt }
                  : message)
            : [...priorMessages,
                { role: 'user', content: historyPrompt },
                { role: 'assistant', content: result.text }];
        const finalSkills = finalMessages.map((_, index) =>
          index === history.length
            ? input.skillName ?? null
            : priorSkills[index] ?? null);
        await attemptHistorySave(sessionId, {
          workspace: sessionWorkspace,
          turns: projectTurns(finalMessages, finalSkills),
          messages: finalMessages,
          messageSkills: finalSkills,
          sideChat,
          workspaceBound: input.workspace !== undefined,
        }, emit);
        await mcpManager?.disconnectAll().catch(() => undefined);
        emit({
          type: 'completed', text: result.text, model, priceTier: tier,
          ...(measuredUsage ? { usage: measuredUsage } : {}),
        });
        return {
          text: result.text, model, priceTier: tier,
          ...(measuredUsage ? { usage: measuredUsage } : {}),
        };
      } catch (error) {
        await mcpManager?.disconnectAll().catch(() => undefined);
        emit({
          type: 'error',
          message: error instanceof Error ? error.message : 'Local chat failed.',
          ...(error instanceof ReferenceAttachmentError
            ? { referencePath: error.referencePath } : {}),
        });
        throw error;
      }
    },
  };
}

/**
 * Structured messages between Desktop main and the workspace host.
 * Health remains a plain string on the same channel; anything with a
 * local type field is handled here and never reaches the Gateway
 * connection logic.
 */
export type DesktopLocalHostMessage =
  | {
      type: 'local-chat';
      requestId: string;
      prompt: string;
      history?: DesktopLocalChatMessage[];
      sessionId?: string;
      parentSessionId?: string;
      workspace?: string;
      permissionMode?: PermissionMode;
      modelId?: string;
      reasoningEffort?: ReasoningEffort;
      worktree?: boolean;
      branch?: string;
      attachments?: DesktopLocalAttachment[];
      additionalDirectories?: string[];
      skillName?: string;
      webSearch?: boolean;
      knowledge?: boolean;
      memoryEnabled?: boolean;
    }
  | {
      type: 'local-skills';
      requestId: string;
      workspace?: string;
      additionalDirectories?: string[];
    }
  | {
      type: 'local-workspace-trust';
      requestId: string; workspacePath: string; confirm?: boolean;
    }
  | {
      /** Absent enabled reads the local opt-in; a boolean writes the
       * user settings layer and reports the effective value back. */
      type: 'local-memory-sensitive-topics';
      requestId: string; enabled?: boolean;
    }
  | { type: 'local-chat-cancel'; requestId: string }
  | { type: 'local-worktrees'; requestId: string; workspacePath: string }
  | {
      type: 'local-worktree-create'; requestId: string;
      workspacePath: string; name: string;
    }
  | {
      type: 'local-worktree-remove'; requestId: string;
      workspacePath: string; name: string; commitFirst?: boolean;
    }
  | { type: 'local-branches'; requestId: string; workspacePath: string }
  | {
      type: 'local-branch-switch'; requestId: string;
      workspacePath: string; branch: string;
    }
  | {
      type: 'local-session-worktree'; requestId: string;
      workspacePath: string; sessionId: string;
    }
  | { type: 'local-status'; requestId: string }
  | {
      type: 'local-approval-response';
      requestId: string;
      approvalId: string;
      approved: boolean;
      feedback?: string;
      mode?: PermissionMode;
      ruleScope?: 'session' | 'persistent';
      inquiryResponse?: AskUserQuestionResponse;
    }
  | { type: 'local-branch'; requestId: string; workspacePath: string }
  | { type: 'local-history'; requestId: string; sessionId: string; workspace?: string }
  | {
      type: 'local-sessions'; requestId: string;
      action: 'list' | 'search' | 'archive' | 'delete' | 'rename'
        | 'pin' | 'export' | 'retry-save';
      id?: string; query?: string; archived?: boolean;
      pinned?: boolean; title?: string;
    }
  | { type: 'local-side-chats'; requestId: string; parentSessionId: string }
  | {
      type: 'local-side-chat-delete' | 'local-side-chat-clear';
      requestId: string; id: string; parentSessionId: string;
    }
  | {
      type: 'local-side-chat-directories';
      requestId: string; id: string; parentSessionId: string;
      directories: string[];
    }
  | {
      type: 'local-rewind-list'; requestId: string; sessionId: string;
      workspace: string; additionalDirectories?: string[];
    }
  | {
      type: 'local-rewind-preview' | 'local-rewind-apply';
      requestId: string; sessionId: string; workspace: string;
      turnIndex?: number; checkpointId?: string; mode?: RewindMode;
      additionalDirectories?: string[];
    };

const MAX_PROMPT_CHARS = 200_000;
const MAX_HISTORY_MESSAGES = 200;
const MAX_WORKSPACE_CHARS = 4_096;
export const DESKTOP_LOCAL_APPROVAL_TIMEOUT_MS = 300_000;

const validRequestId = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= 128;

function parseHistory(value: unknown): DesktopLocalChatMessage[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > MAX_HISTORY_MESSAGES) return undefined;
  const history: DesktopLocalChatMessage[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== 'object') return undefined;
    const { role, content, skillName } = entry as {
      role?: unknown; content?: unknown; skillName?: unknown;
    };
    if ((role !== 'user' && role !== 'assistant') ||
        typeof content !== 'string' || content.length > MAX_PROMPT_CHARS
        || (skillName !== undefined && (typeof skillName !== 'string'
          || !skillName || skillName.length > 128))) return undefined;
    history.push({ role, content,
      ...(skillName ? { skillName } : {}) });
  }
  return history;
}

function parseAttachments(value: unknown): DesktopLocalAttachment[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > 10) return undefined;
  const attachments: DesktopLocalAttachment[] = [];
  let totalBase64 = 0;
  for (const entry of value) {
    if (!entry || typeof entry !== 'object') return undefined;
    const { name, mediaType, dataBase64, referencePath } = entry as {
      name?: unknown; mediaType?: unknown;
      dataBase64?: unknown; referencePath?: unknown;
    };
    if (typeof name !== 'string' || !name || name.length > 512
        || typeof mediaType !== 'string' || mediaType.length > 128) {
      return undefined;
    }
    const hasData = typeof dataBase64 === 'string' && dataBase64.length > 0;
    const hasReference = typeof referencePath === 'string'
      && referencePath.length > 0 && referencePath.length <= MAX_WORKSPACE_CHARS;
    if (hasData === hasReference) return undefined;
    if (hasData) {
      // 25MiB per file / 50MiB per message, base64-inflated.
      if ((dataBase64 as string).length > 36 * 1024 * 1024) return undefined;
      totalBase64 += (dataBase64 as string).length;
      if (totalBase64 > 72 * 1024 * 1024) return undefined;
    }
    attachments.push({
      name, mediaType,
      ...(hasData ? { dataBase64: dataBase64 as string } : {}),
      ...(hasReference ? { referencePath: referencePath as string } : {}),
    });
  }
  return attachments;
}

function parseAdditionalDirectories(value: unknown): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > 16) return undefined;
  const directories: string[] = [];
  for (const entry of value) {
    if (typeof entry !== 'string' || !entry
        || entry.length > MAX_WORKSPACE_CHARS || !path.isAbsolute(entry)) {
      return undefined;
    }
    directories.push(entry);
  }
  return directories;
}

export function isDesktopLocalHostMessage(data: unknown): data is DesktopLocalHostMessage {
  if (!data || typeof data !== 'object') return false;
  const type = (data as { type?: unknown }).type;
  return type === 'local-chat' || type === 'local-chat-cancel' || type === 'local-status'
    || type === 'local-approval-response' || type === 'local-branch'
    || type === 'local-skills'
    || type === 'local-worktrees' || type === 'local-worktree-remove'
    || type === 'local-worktree-create'
    || type === 'local-branches' || type === 'local-branch-switch'
    || type === 'local-session-worktree'
    || type === 'local-history' || type === 'local-sessions'
    || type === 'local-side-chats'
    || type === 'local-side-chat-delete'
    || type === 'local-side-chat-clear'
    || type === 'local-side-chat-directories'
    || type === 'local-rewind-list' || type === 'local-rewind-preview'
    || type === 'local-rewind-apply' || type === 'local-workspace-trust'
    || type === 'local-memory-sensitive-topics';
}

export function createDesktopLocalHostHandler(deps: {
  createRuntime: () => Promise<DesktopLocalRuntime>;
  post: (message: unknown) => void;
  /** Approval wait budget; expiry denies. Injectable for tests. */
  approvalTimeoutMs?: number;
  queryBranch?: (workspacePath: string) => Promise<DesktopLocalBranchResult>;
  listWorktrees?: (workspacePath: string) => Promise<DesktopWorktreeEntry[]>;
  createWorktree?: (input: {
    workspace: string; name: string;
  }) => Promise<DesktopWorktreeInfo>;
  removeWorktree?: (input: {
    workspace: string; name: string; commitFirst?: boolean;
  }) => Promise<{
    name: string; branch: string | null; committed: boolean;
    commit?: string; pruned?: boolean;
  }>;
  listBranches?: (workspacePath: string) => Promise<DesktopBranchList>;
  switchBranch?: (input: {
    workspace: string; branch: string;
  }) => Promise<{ branch: string; switched: boolean }>;
  getSessionWorktree?: (input: {
    workspace: string; sessionId: string;
  }) => Promise<DesktopWorktreeEntry | null>;
}): (data: unknown) => Promise<boolean> {
  let runtimePromise: Promise<DesktopLocalRuntime> | undefined;
  const active = new Map<string, AbortController>();
  const pendingApprovals = new Map<string, (response: DesktopLocalApprovalResponse) => void>();
  const runtime = () => runtimePromise ??= deps.createRuntime().catch(error => {
    // A failed construction (e.g. identity lookup) must not poison the
    // host for the rest of its lifetime; the next request retries.
    runtimePromise = undefined;
    throw error;
  });
  const postEvent = (requestId: string, event: DesktopLocalChatEvent) =>
    deps.post({ type: 'local-chat-event', requestId, event });
  const postError = (requestId: string, message: string) =>
    postEvent(requestId, { type: 'error', message });
  const approvalTimeoutMs = deps.approvalTimeoutMs ?? DESKTOP_LOCAL_APPROVAL_TIMEOUT_MS;

  return async (data: unknown): Promise<boolean> => {
    if (!isDesktopLocalHostMessage(data)) return false;
    const message = data as { type?: unknown; requestId?: unknown };
    if (!validRequestId(message.requestId)) return true;
    const requestId = message.requestId;

    if (message.type === 'local-chat-cancel') {
      active.get(requestId)?.abort();
      return true;
    }
    if (message.type === 'local-approval-response') {
      const { approvalId, approved, feedback, mode, ruleScope, inquiryResponse } = data as {
        approvalId?: unknown; approved?: unknown;
        feedback?: unknown; mode?: unknown; ruleScope?: unknown;
        inquiryResponse?: unknown;
      };
      const parsedInquiry = inquiryResponse === undefined
        ? undefined
        : askUserQuestionResponseSchema.safeParse(inquiryResponse);
      if (validRequestId(approvalId) && typeof approved === 'boolean'
          && (feedback === undefined
            || (typeof feedback === 'string' && feedback.length <= 2000))
          && (mode === undefined || mode === 'manual' || mode === 'auto' || mode === 'bypass')
          && (ruleScope === undefined || ruleScope === 'session'
            || ruleScope === 'persistent')
          && (parsedInquiry === undefined || parsedInquiry.success)) {
        pendingApprovals.get(`${requestId}:${approvalId}`)?.({
          approved,
          feedback: feedback as string | undefined,
          mode: mode as PermissionMode | undefined,
          ruleScope: ruleScope as 'session' | 'persistent' | undefined,
          inquiryResponse: parsedInquiry?.success ? parsedInquiry.data : undefined,
        });
      }
      return true;
    }
    if (message.type === 'local-branch') {
      const { workspacePath } = data as { workspacePath?: unknown };
      if (typeof workspacePath !== 'string' || !workspacePath
          || workspacePath.length > MAX_WORKSPACE_CHARS
          || !path.isAbsolute(workspacePath)) {
        deps.post({
          type: 'local-branch-result',
          requestId,
          error: 'Invalid local branch request.',
        });
        return true;
      }
      try {
        const result = await (deps.queryBranch ?? queryDesktopLocalBranch)(workspacePath);
        deps.post({ type: 'local-branch-result', requestId, result });
      } catch (error) {
        deps.post({
          type: 'local-branch-result',
          requestId,
          error: error instanceof Error ? error.message : 'Local branch query failed.',
        });
      }
      return true;
    }
    if (message.type === 'local-worktrees'
        || message.type === 'local-worktree-create'
        || message.type === 'local-worktree-remove'
        || message.type === 'local-branches'
        || message.type === 'local-branch-switch'
        || message.type === 'local-session-worktree') {
      const { workspacePath, name, commitFirst, sessionId, branch } = data as {
        workspacePath?: unknown; name?: unknown;
        commitFirst?: unknown; sessionId?: unknown; branch?: unknown;
      };
      const resultType = `${message.type}-result`;
      if (typeof workspacePath !== 'string' || !workspacePath
          || workspacePath.length > MAX_WORKSPACE_CHARS
          || !path.isAbsolute(workspacePath)
          || ((message.type === 'local-worktree-remove'
              || message.type === 'local-worktree-create')
            && ((typeof name !== 'string' || !name || name.length > 64)
              || (commitFirst !== undefined && typeof commitFirst !== 'boolean')))
          || (message.type === 'local-branch-switch'
            && (typeof branch !== 'string' || !branch || branch.length > 1024))
          || (message.type === 'local-session-worktree'
            && !validRequestId(sessionId))) {
        deps.post({ type: resultType, requestId, error: 'Invalid worktree request.' });
        return true;
      }
      try {
        const result = message.type === 'local-worktrees'
          ? await (deps.listWorktrees ?? listDesktopWorktrees)(workspacePath)
          : message.type === 'local-worktree-create'
            ? await (deps.createWorktree ?? createPermanentDesktopWorktree)({
                workspace: workspacePath, name: name as string,
              })
          : message.type === 'local-worktree-remove'
            ? await (deps.removeWorktree ?? removeDesktopWorktree)({
                workspace: workspacePath, name: name as string,
                commitFirst: commitFirst === true,
              })
            : message.type === 'local-branches'
              ? await (deps.listBranches ?? listDesktopBranches)(workspacePath)
              : message.type === 'local-branch-switch'
                ? await (deps.switchBranch ?? switchDesktopBranch)({
                    workspace: workspacePath, branch: branch as string,
                  })
              : await (deps.getSessionWorktree ?? getDesktopSessionWorktree)({
                  workspace: workspacePath, sessionId: sessionId as string,
                });
        deps.post({ type: resultType, requestId, result });
      } catch (error) {
        deps.post({
          type: resultType, requestId,
          error: error instanceof Error ? error.message : 'Worktree request failed.',
        });
      }
      return true;
    }
    if (message.type === 'local-history') {
      const { sessionId, workspace } = data as {
        sessionId?: unknown; workspace?: unknown;
      };
      if (!validRequestId(sessionId)
          || (workspace !== undefined && (typeof workspace !== 'string'
            || !workspace || workspace.length > MAX_WORKSPACE_CHARS
            || !path.isAbsolute(workspace)))) {
        deps.post({
          type: 'local-history-result', requestId,
          error: 'Invalid local history request.',
        });
        return true;
      }
      try {
        const result = await (await runtime()).loadHistory(
          sessionId, workspace as string | undefined);
        deps.post({ type: 'local-history-result', requestId, result });
      } catch (error) {
        // Failure is explicit (docs/specs/session-reliability.md), never an empty history.
        deps.post({
          type: 'local-history-result', requestId,
          error: error instanceof Error
            ? error.message : 'Local history could not be read.',
        });
      }
      return true;
    }
    if (message.type === 'local-sessions') {
      const { action, id, query, archived, pinned, title } = data as {
        action?: unknown; id?: unknown; query?: unknown;
        archived?: unknown; pinned?: unknown; title?: unknown;
      };
      const actions = [
        'list', 'search', 'archive', 'delete', 'rename', 'pin',
        'export', 'retry-save', 'clear',
      ];
      const needsId = action !== 'list' && action !== 'search';
      if (typeof action !== 'string' || !actions.includes(action)
          || (needsId && !validRequestId(id))
          || (action === 'search' && (typeof query !== 'string'
            || !query.trim() || query.length > 200))
          || (action === 'archive' && typeof archived !== 'boolean')
          || (action === 'pin' && typeof pinned !== 'boolean')
          || (action === 'rename' && (typeof title !== 'string'
            || !title.trim() || title.length > 200))) {
        deps.post({
          type: 'local-sessions-result', requestId,
          error: 'Invalid local session request.',
        });
        return true;
      }
      try {
        const local = await runtime();
        const result = action === 'list'
          ? await local.listLocalSessions()
          : action === 'search'
            ? await local.searchLocalSessions(query as string)
            : action === 'archive'
              ? await local.setLocalSessionArchived(
                  id as string, archived as boolean)
              : action === 'delete'
                ? await local.deleteLocalSession(id as string)
                : action === 'clear'
                  ? await local.clearLocalSession(id as string)
                : action === 'rename'
                  ? await local.renameLocalSession(id as string, title as string)
                  : action === 'pin'
                    ? await local.setLocalSessionPinned(
                        id as string, pinned as boolean)
                    : action === 'export'
                      ? await local.exportLocalSession(id as string)
                      : await local.retryHistorySave(id as string);
        deps.post({ type: 'local-sessions-result', requestId, result });
      } catch (error) {
        deps.post({
          type: 'local-sessions-result', requestId,
          error: error instanceof Error
            ? error.message : 'Local session request failed.',
        });
      }
      return true;
    }
    if (message.type === 'local-side-chats'
        || message.type === 'local-side-chat-delete'
        || message.type === 'local-side-chat-clear'
        || message.type === 'local-side-chat-directories') {
      const { id, parentSessionId, directories: rawDirectories } = data as {
        id?: unknown; parentSessionId?: unknown; directories?: unknown;
      };
      const directories = parseAdditionalDirectories(rawDirectories);
      const resultType = `${message.type}-result`;
      if (!validRequestId(parentSessionId)
          || (message.type !== 'local-side-chats' && !validRequestId(id))
          || (message.type === 'local-side-chat-directories'
            && directories === undefined)) {
        deps.post({ type: resultType, requestId, error: 'Invalid side chat request.' });
        return true;
      }
      try {
        const local = await runtime();
        const result = message.type === 'local-side-chats'
          ? await local.listSideChats(parentSessionId)
          : message.type === 'local-side-chat-delete'
            ? await local.deleteSideChat(id as string, parentSessionId)
            : message.type === 'local-side-chat-clear'
              ? await local.clearSideChat(id as string, parentSessionId)
              : await local.updateSideChatDirectories(
                  id as string, parentSessionId, directories ?? []);
        deps.post({ type: resultType, requestId, result });
      } catch (error) {
        deps.post({
          type: resultType, requestId,
          error: error instanceof Error ? error.message : 'Side chat request failed.',
        });
      }
      return true;
    }
    if (message.type === 'local-rewind-list'
        || message.type === 'local-rewind-preview'
        || message.type === 'local-rewind-apply') {
      const {
        sessionId, workspace, turnIndex, checkpointId, mode,
        additionalDirectories: rawAdditionalDirectories,
      } = data as {
        sessionId?: unknown; workspace?: unknown;
        turnIndex?: unknown; checkpointId?: unknown; mode?: unknown;
        additionalDirectories?: unknown;
      };
      const additionalDirectories = rawAdditionalDirectories === undefined
        ? undefined
        : Array.isArray(rawAdditionalDirectories)
          && rawAdditionalDirectories.length <= 16
          && rawAdditionalDirectories.every(directory =>
            typeof directory === 'string' && directory.length > 0
            && directory.length <= MAX_WORKSPACE_CHARS
            && path.isAbsolute(directory))
          ? rawAdditionalDirectories as string[]
          : null;
      const modeValid = mode === undefined
        || mode === 'both' || mode === 'code' || mode === 'conversation';
      const targetValid = message.type === 'local-rewind-list'
        || (Number.isInteger(turnIndex) && (turnIndex as number) >= 0
          && (turnIndex as number) <= 100_000 && checkpointId === undefined)
        || (typeof checkpointId === 'string'
          && /^[a-f0-9-]{36}$/.test(checkpointId) && turnIndex === undefined);
      if (!validRequestId(sessionId)
          || typeof workspace !== 'string' || !workspace
          || workspace.length > MAX_WORKSPACE_CHARS
          || !path.isAbsolute(workspace) || !targetValid || !modeValid
          || additionalDirectories === null) {
        deps.post({
          type: 'local-rewind-result', requestId,
          error: 'Invalid rewind request.',
        });
        return true;
      }
      try {
        const local = await runtime();
        const target: DesktopLocalRewindTarget = turnIndex !== undefined
          ? { turnIndex: turnIndex as number, mode: mode as RewindMode | undefined }
          : { checkpointId: checkpointId as string };
        const result = message.type === 'local-rewind-list'
          ? await local.listRewind(sessionId, workspace, additionalDirectories)
          : message.type === 'local-rewind-preview'
            ? await local.previewRewind(
              sessionId, workspace, target, additionalDirectories)
            : await local.applyRewind(
              sessionId, workspace, target, additionalDirectories);
        deps.post({ type: 'local-rewind-result', requestId, result });
      } catch (error) {
        deps.post({
          type: 'local-rewind-result', requestId,
          error: error instanceof Error ? error.message : 'Rewind failed.',
        });
      }
      return true;
    }
    if (message.type === 'local-workspace-trust') {
      const { workspacePath, confirm } = data as {
        workspacePath?: unknown; confirm?: unknown;
      };
      if (typeof workspacePath !== 'string' || !workspacePath
          || workspacePath.length > MAX_WORKSPACE_CHARS
          || !path.isAbsolute(workspacePath)
          || (confirm !== undefined && typeof confirm !== 'boolean')) {
        deps.post({
          type: 'local-workspace-trust-result', requestId,
          error: 'Invalid workspace trust request.',
        });
        return true;
      }
      try {
        const result = await (await runtime()).workspaceTrust(
          workspacePath, confirm === true);
        deps.post({ type: 'local-workspace-trust-result', requestId, result });
      } catch (error) {
        deps.post({
          type: 'local-workspace-trust-result', requestId,
          error: error instanceof Error ? error.message : 'Workspace trust check failed.',
        });
      }
      return true;
    }
    if (message.type === 'local-skills') {
      const { workspace, additionalDirectories: rawDirs } = data as {
        workspace?: unknown; additionalDirectories?: unknown;
      };
      const additionalDirectories =
        parseAdditionalDirectories(rawDirs);
      if ((workspace !== undefined && (typeof workspace !== 'string'
            || !workspace || workspace.length > MAX_WORKSPACE_CHARS
            || !path.isAbsolute(workspace)))
          || (rawDirs !== undefined && additionalDirectories === undefined)) {
        deps.post({
          type: 'local-skills-result', requestId,
          error: 'Invalid local skills request.',
        });
        return true;
      }
      try {
        const result = await (await runtime()).listSkills(
          workspace as string | undefined, additionalDirectories);
        deps.post({ type: 'local-skills-result', requestId, result });
      } catch (error) {
        deps.post({
          type: 'local-skills-result', requestId,
          error: error instanceof Error ? error.message : 'Local skills unavailable.',
        });
      }
      return true;
    }
    if (message.type === 'local-memory-sensitive-topics') {
      const { enabled } = data as { enabled?: unknown };
      if (enabled !== undefined && typeof enabled !== 'boolean') {
        deps.post({
          type: 'local-memory-sensitive-topics-result', requestId,
          error: 'Invalid local memory settings request.',
        });
        return true;
      }
      try {
        const local = await runtime();
        const result = enabled === undefined
          ? await local.getMemorySensitiveTopics()
          : await local.setMemorySensitiveTopics(enabled);
        deps.post({
          type: 'local-memory-sensitive-topics-result', requestId, result,
        });
      } catch (error) {
        deps.post({
          type: 'local-memory-sensitive-topics-result', requestId,
          error: error instanceof Error
            ? error.message : 'Local memory settings unavailable.',
        });
      }
      return true;
    }
    if (message.type === 'local-status') {
      try {
        const status = (await runtime()).status();
        deps.post({ type: 'local-status-result', requestId, status });
      } catch (error) {
        deps.post({
          type: 'local-status-result',
          requestId,
          error: error instanceof Error ? error.message : 'Local runtime unavailable.',
        });
      }
      return true;
    }

    const {
      prompt, history: rawHistory, sessionId, parentSessionId, workspace,
      permissionMode, modelId,
      reasoningEffort: rawReasoningEffort,
      worktree, branch, attachments: rawAttachments,
      additionalDirectories: rawAdditionalDirectories,
      skillName, webSearch, knowledge, memoryEnabled,
    } = data as {
      prompt?: unknown; history?: unknown; sessionId?: unknown;
      parentSessionId?: unknown;
      workspace?: unknown; permissionMode?: unknown; modelId?: unknown;
      reasoningEffort?: unknown;
      worktree?: unknown;
      branch?: unknown;
      attachments?: unknown; additionalDirectories?: unknown;
      skillName?: unknown; webSearch?: unknown; knowledge?: unknown;
      memoryEnabled?: unknown;
    };
    const reasoningEffort = rawReasoningEffort === undefined
      ? undefined
      : reasoningEffortSchema.safeParse(rawReasoningEffort).data;
    const history = parseHistory(rawHistory);
    const attachments = parseAttachments(rawAttachments);
    const additionalDirectories =
      parseAdditionalDirectories(rawAdditionalDirectories);
    if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > MAX_PROMPT_CHARS ||
        (rawHistory !== undefined && history === undefined) ||
        (sessionId !== undefined && !validRequestId(sessionId)) ||
        (parentSessionId !== undefined
          && (!validRequestId(parentSessionId) || sessionId === undefined
            || parentSessionId === sessionId)) ||
        (workspace !== undefined && (typeof workspace !== 'string' || !workspace
          || workspace.length > MAX_WORKSPACE_CHARS || !path.isAbsolute(workspace))) ||
        (permissionMode !== undefined
          && permissionMode !== 'manual' && permissionMode !== 'auto'
          && permissionMode !== 'bypass') ||
        (modelId !== undefined && (typeof modelId !== 'string'
          || !modelId || modelId.length > 128)) ||
        (rawReasoningEffort !== undefined && reasoningEffort === undefined) ||
        (worktree !== undefined && typeof worktree !== 'boolean') ||
        (worktree === true && workspace === undefined) ||
        (branch !== undefined && (typeof branch !== 'string' || !branch
          || branch.length > 1024 || /[\u0000-\u001f\u007f]/.test(branch))) ||
        (branch !== undefined && workspace === undefined) ||
        (rawAttachments !== undefined && attachments === undefined) ||
        (rawAdditionalDirectories !== undefined
          && additionalDirectories === undefined) ||
        (skillName !== undefined && (typeof skillName !== 'string'
          || !skillName || skillName.length > 128
          || /[\s/]/.test(skillName))) ||
        (webSearch !== undefined && typeof webSearch !== 'boolean') ||
        (knowledge !== undefined && typeof knowledge !== 'boolean') ||
        (memoryEnabled !== undefined && typeof memoryEnabled !== 'boolean')) {
      postError(requestId, 'Invalid local chat request.');
      return true;
    }
    if (active.has(requestId)) {
      postError(requestId, 'A local chat request with this id is already in progress.');
      return true;
    }
    const controller = new AbortController();
    active.set(requestId, controller);
    // Approval asks go out as their own host message; the matching
    // local-approval-response (or timeout/abort) settles them, and
    // anything else denies.
    const approve = (
      request: DesktopLocalApprovalRequest,
    ): Promise<DesktopLocalApprovalResponse> =>
      new Promise<DesktopLocalApprovalResponse>(resolve => {
        const key = `${requestId}:${request.approvalId}`;
        const settle = (response: DesktopLocalApprovalResponse) => {
          clearTimeout(timer);
          controller.signal.removeEventListener('abort', onAbort);
          pendingApprovals.delete(key);
          resolve(response);
        };
        const onAbort = () => settle({ approved: false });
        const timer = setTimeout(() => settle({ approved: false }), approvalTimeoutMs);
        timer.unref?.();
        if (controller.signal.aborted) {
          settle({ approved: false });
          return;
        }
        controller.signal.addEventListener('abort', onAbort, { once: true });
        pendingApprovals.set(key, settle);
        deps.post({
          type: 'local-approval-request', requestId, ...request,
          expiresAt: Date.now() + approvalTimeoutMs,
        });
      });
    let terminal = false;
    try {
      const local = await runtime();
      await local.runChat(
        {
          prompt,
          history,
          sessionId: sessionId as string | undefined,
          parentSessionId: parentSessionId as string | undefined,
          workspace: workspace as string | undefined,
          permissionMode: permissionMode as PermissionMode | undefined,
          modelId: modelId as string | undefined,
          reasoningEffort,
          worktree: worktree === true,
          branch: branch as string | undefined,
          attachments,
          additionalDirectories,
          skillName: skillName as string | undefined,
          webSearch: webSearch as boolean | undefined,
          knowledge: knowledge as boolean | undefined,
          memoryEnabled: memoryEnabled as boolean | undefined,
          approve,
        },
        event => {
          if (event.type === 'completed' || event.type === 'error') terminal = true;
          // The approval ask itself travels as local-approval-request
          // (posted by approve above), not as a chat event.
          if (event.type !== 'approval-request') postEvent(requestId, event);
        },
        controller.signal,
      );
    } catch (error) {
      // runChat already emitted its terminal error event; only failures
      // before it started (runtime construction) need one here.
      if (!terminal) {
        postError(requestId, error instanceof Error ? error.message : 'Local chat failed.');
      }
    } finally {
      active.delete(requestId);
      for (const [key, settle] of [...pendingApprovals]) {
        if (key.startsWith(`${requestId}:`)) settle({ approved: false });
      }
    }
    return true;
  };
}
