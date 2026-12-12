/**
 * Ocean-authored candidate declarations, not recovered original source.
 * Producers: BashTool, PowerShellTool, AgentTool, SkillTool, WebSearchTool,
 * TaskOutputTool and services/mcp/client.ts. Only observed variants are
 * represented. REPLToolProgress and SdkWorkflowProgress remain unresolved;
 * do not silently broaden this union to cover unknown events.
 */
import type { AssistantMessage, UserMessage } from './message.js';
type ShellFields = {
  output: string;
  fullOutput: string;
  elapsedTimeSeconds: number;
  totalLines: number;
  totalBytes?: number;
  taskId?: string;
  timeoutMs?: number;
};
export type BashProgress = ShellFields & { type: 'bash_progress' };
export type PowerShellProgress = ShellFields & { type: 'powershell_progress' };
export type ShellProgress = BashProgress | PowerShellProgress;
type AgentFields<M extends AssistantMessage | UserMessage> = {
  message: M;
  prompt: string;
  agentId: string;
};
export type AgentToolProgress<M extends AssistantMessage | UserMessage = AssistantMessage | UserMessage> = AgentFields<M> & { type: 'agent_progress' };
export type SkillToolProgress<M extends AssistantMessage | UserMessage = AssistantMessage | UserMessage> = AgentFields<M> & { type: 'skill_progress' };
export type WebSearchProgress =
  | { type: 'query_update'; query: string }
  | { type: 'search_results_received'; resultCount: number; query: string };
type MCPFields = { type: 'mcp_progress'; serverName: string; toolName: string };
export type MCPProgress = MCPFields & {
  status: 'started' | 'completed' | 'failed' | 'progress';
  elapsedTimeMs?: number;
  progress?: number;
  total?: number;
  progressMessage?: string;
};
export type TaskOutputProgress<TaskType extends string = string> = {
  type: 'waiting_for_task';
  taskDescription: string;
  taskType: TaskType;
};
/** Deliberately not named ToolProgressData: the full union is not recovered. */
export type ObservedToolProgressData =
  | ShellProgress | AgentToolProgress | SkillToolProgress
  | WebSearchProgress | MCPProgress | TaskOutputProgress;
