// Core types for Ocean CLI

import type { UIMessage, ModelMessage } from 'ai';
import type { SecurityAuditResult } from './utils/security.js';

// Canonical, evidence-backed reference declaration modules. Re-export types
// only; the current Host execution/message contracts remain authoritative
// until their consuming Tool system modules are migrated.
export type { DeepImmutable, Permutations } from './types/utils.js';
export type { QuerySource } from './constants/querySource.js';
export type { MessageIdentity, AssistantMessage, UserMessage, ProgressMessage, ObservedSystemMessage, SystemCompactBoundaryMessage, ToolUseSummaryMessage } from './types/message.js';
export type { BashProgress, PowerShellProgress, ShellProgress as ReferenceShellProgress, AgentToolProgress, SkillToolProgress, MCPProgress, TaskOutputProgress, WebSearchProgress, ObservedToolProgressData } from './types/tools.js';
export type { NotebookCell, NotebookContent, NotebookCellSource } from './types/notebook.js';

// ─── Tool System ──────────────────────────────────────────────

export interface ToolDefinition<TInput = any, TOutput = any> {
  name: string;
  description: string;
  inputSchema: any; // Zod schema
  execute: (input: TInput, context: ToolContext) => Promise<TOutput>;
}

export interface ToolContext {
  /** Host-only @ discovery; model-facing Glob remains bounded. */
  referenceDiscovery?: boolean;
  /** Native interactive Host trust guard, never supplied by model arguments. */
  verifyWorkspaceTrust?: () => void;
  /** Canonical additional roots supplied by the trusted Host. */
  additionalWorkingRoots?: readonly string[];
  /** Host-only exact external Read authorization; never a working-root grant. */
  authorizeExternalRead?: (lexical: string, resolved: string) => boolean;
  /** Exact external mutation target, supplied only by the Host for this call. */
  authorizeExternalEdit?: (lexical: string, resolved: string) => boolean;
  commandAdditionalDirectories?: readonly string[];
  getAdditionalWorkingRoots?: () => readonly string[];
  verifyCheckpointPolicy?: () => void;
  getSandboxPolicy?: (cwd: string) => import('./utils/sandbox/sandboxConfig.js').SandboxPolicy;
  evaluateCheckpointPath?: (tool: 'file_read' | 'file_write', target: string) => import('@ocean/core/permission-policy').PermissionAction;
  permissionMode?: import('@ocean/core/permission-policy').PermissionMode;
  getPermissionMode?: () => import('@ocean/core/permission-policy').PermissionMode | undefined;
  autoPolicies?: import('@ocean/core/permission-policy').AutoPolicies;
  getAutoPolicies?: () => import('@ocean/core/permission-policy').AutoPolicies | undefined;
  commandPermissionSettings?: { value: import('@ocean/core/permission-policy').PermissionSettings; root: string };
  permissionSources?: ReadonlySet<'user' | 'project' | 'local'>;
  cwd: string;
  userId: string;
  sessionId: string;
  /** Resolves the active id after /new or /resume changes the conversation. */
  getSessionId?: () => string;
  runId?: string;
  toolCallId?: string;
  /** Transient Host-only progress, not a tool argument or durable receipt. */
  onShellProgress?: (id: string, name: 'bash' | 'powershell', progress: import('./tools/shellProgress.js').ShellProgress) => void;
  /** Host-only invocation channel, never part of a tool input schema. */
  skillInvocation?: 'user';
  /** Host-only child execution channel; never a model input. */
  skillFork?: (skill: LoadedSkill, instructions: string, args?: string, body?: string) => Promise<{ taskId: string; agent: string; result: string }>;
  signal?: AbortSignal;
}

export interface ToolResult<T = any> {
  data: T;
  audit?: SecurityAuditResult;
  ui?: {
    uiType: string;
    props: Record<string, any>;
  };
  error?: string;
}

// ─── Skill System ─────────────────────────────────────────────

export interface SkillManifest {
  name: string;
  description: string;
  'allowed-tools'?: string[];
  'requires-approval'?: string[];
  'disable-model-invocation'?: boolean;
  'user-invocable'?: boolean;
  'argument-hint'?: string;
  arguments?: string[];
  paths?: string[];
  compatibility?: string;
  context?: 'inline' | 'fork';
  agent?: string;
  /** Plugin command author selects a supported shell; host policy still applies. */
  shell?: 'bash'|'powershell';
  locales?: Record<string, {
    displayName: string;
    description: string;
  }>;
}

export interface LoadedSkill {
  /** Provenance determined by discovery; never trusted from SKILL.md frontmatter. */
  source?: 'plugin' | 'user' | 'project';
  manifest: SkillManifest;
  content: string;
  sourcePath: string;
  /** Host-derived metadata for installed plugin commands, not frontmatter. */
  pluginCommand?: { dataDirectory?: string };
}

// ─── LLM System ──────────────────────────────────────────────

export type ModelProvider = 'deepseek' | 'anthropic' | 'gemini' | 'dashscope' | 'openai' | 'local';

export interface ModelConfig {
  id: string;
  provider: ModelProvider;
  baseURL: string;
  apiKey: string;
}

export interface ChatState {
  messages: UIMessage[];
  sessionId: string;
  modelId?: string;
}

// ─── CLI Configuration ───────────────────────────────────────

export interface CliConfig {
  defaultAiProvider?: string;
  deepseekApiKey?: string;
  deepseekBaseUrl?: string;
  deepseekModel?: string;
  /** Reasoning effort for DeepSeek thinking mode. Defaults to 'medium'. */
  deepseekReasoningEffort?: 'low' | 'medium' | 'high';
  /** Enable DeepSeek thinking mode. Defaults to true. */
  deepseekThinking?: boolean;
  /** Maximum output tokens per model turn. Defaults to 8192. */
  maxOutputTokens?: number;
  anthropicApiKey?: string;
  anthropicModel?: string;
  geminiApiKey?: string;
  geminiModel?: string;
  dashscopeApiKey?: string;
  dashscopeBaseUrl?: string;
  dashscopeModel?: string;
  openaiApiKey?: string;
  openaiBaseUrl?: string;
  openaiModel?: string;
  localApiKey?: string;
  localBaseUrl?: string;
  localModel?: string;
  /** OCEAN_MODEL_ROUTING JSON: peak/off-peak routing (see @ocean/core model-pricing). */
  modelRouting?: string;

  // Gateway settings
  gatewayUrl?: string;
  gatewayMode?: boolean;

  // Identity
  userId?: string;

  // Workspace
  workspacePath?: string;

  // MCP
  mcpConfigPath?: string;
}

// ─── RPC Types (for Gateway mode) ────────────────────────────

export interface RpcRequest {
  id: string;
  method: string;
  params?: Record<string, any>;
}

export interface RpcResponse {
  id: string;
  result?: any;
  error?: string;
}
