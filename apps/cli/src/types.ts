// Core types for Ocean CLI

import type { UIMessage, ModelMessage } from 'ai';

// Canonical, evidence-backed reference declaration modules. Re-export types
// only; the current Host execution/message contracts remain authoritative
// until their consuming Tool system modules are migrated.
export type { DeepImmutable, Permutations } from './types/utils.js';
export type { QuerySource } from './constants/querySource.js';
export type { MessageIdentity, AssistantMessage, UserMessage, ProgressMessage, ObservedSystemMessage, SystemCompactBoundaryMessage, ToolUseSummaryMessage } from './types/message.js';
export type { BashProgress, PowerShellProgress, ShellProgress as ReferenceShellProgress, AgentToolProgress, SkillToolProgress, MCPProgress, TaskOutputProgress, WebSearchProgress, ObservedToolProgressData } from './types/tools.js';
export type { NotebookCell, NotebookContent, NotebookCellSource } from '@ocean/local-tools/types/notebook.js';

// ─── Tool System ──────────────────────────────────────────────

// The shared local tool layer owns the host contract; CLI re-exports it so
// existing CLI imports keep one spelling.
export type { ToolDefinition, ToolContext, ToolResult, SkillManifest, LoadedSkill } from '@ocean/local-tools/host.js';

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
