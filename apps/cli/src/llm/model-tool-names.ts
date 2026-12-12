import { FILE_READ_TOOL_NAME } from '../tools/FileReadTool/prompt.js';
import { FILE_EDIT_TOOL_NAME } from '../tools/FileEditTool/prompt.js';
import { FILE_WRITE_TOOL_NAME } from '../tools/FileWriteTool/prompt.js';
import { GREP_TOOL_NAME } from '../tools/GrepTool/prompt.js';
import { GLOB_TOOL_NAME } from '../tools/GlobTool/prompt.js';
import { BASH_TOOL_NAME } from '../tools/BashTool/toolName.js';
import { toolUsageGuidance } from './tool-usage-guidance.js';
import type { ModelMessage } from 'ai';
/** Claude Code reference tool names at the provider boundary only.
 * Stable host IDs still drive permissions, Skills, journals, Hooks and RPC.
 * Do not expose two names for the same host executor. */
export function modelToolName(hostName: string): string {
  switch (hostName) {
    case 'bash': return BASH_TOOL_NAME;
    case 'file_read': return FILE_READ_TOOL_NAME;
    case 'file_edit': return FILE_EDIT_TOOL_NAME;
    case 'file_write': return FILE_WRITE_TOOL_NAME;
    case 'grep': return GREP_TOOL_NAME;
    case 'glob': return GLOB_TOOL_NAME;
    case 'powershell': return 'PowerShell';
    default: return hostName;
  }
}

export function modelToolDefinitions(tools: Record<string, any>) {
  const definitions: Record<string, any> = Object.create(null);
  const names = new Map<string, string>();
  for (const [hostName, tool] of Object.entries(tools)) {
    // Internal RPC/recovery stays available; the reference has no Git tool.
    if (hostName === 'local_git') continue;
    const name = modelToolName(hostName);
    if (names.has(name)) throw new Error('Conflicting model tool name: ' + name);
    const { execute: _execute, ...definition } = tool;
    names.set(name, hostName);
    const guidance = toolUsageGuidance(hostName, id =>
      id !== 'local_git' && Object.hasOwn(tools, id) ? modelToolName(id) : undefined);
    definitions[name] = guidance ? {
      ...definition,
      description: guidance,
    } : definition;
  }
  return {
    definitions,
    // Preserve unknown-tool handling by the Core; validate internal aliases
    // before mapping model-originated calls to stable host identities.
    hostName: (name: string) => names.get(name) ?? name,
    // Providers can ignore a published schema. Reject hidden legacy Git
    // and noncanonical shell aliases before they reach the host executor.
    validateModelCall: (name: string, _input: unknown) => {
      if (name === 'local_git') {
        throw new Error('Legacy local_git is not a model tool. Use Bash or PowerShell for Git operations and the dedicated worktree tools for session lifecycle.');
      }
      if (!names.has(name) && (name === 'bash' || name === 'powershell')) {
        throw new Error('Internal shell tool alias is not a model tool. Use the advertised Bash or PowerShell name.');
      }
      if (!names.has(name) && modelToolName(name) !== name) {
        throw new Error('Internal tool alias is not a model tool. Use the advertised ' + modelToolName(name) + ' name.');
      }
    },
  };
}

/** Projection only: retain original tool IDs and signed provider blocks.
 * Durable transcript and tool journal continue using the internal names. */
export function projectModelToolNames(messages: readonly ModelMessage[]): ModelMessage[] {
  return mapMessageToolNames(messages, modelToolName);
}

/** Inverse projection for legacy SDK callbacks and persisted messages. */
export function restoreHostToolNames(messages: readonly ModelMessage[], hostName: (name: string) => string): ModelMessage[] {
  return mapMessageToolNames(messages, hostName);
}

function mapMessageToolNames(messages: readonly ModelMessage[], rename: (name: string) => string): ModelMessage[] {
  return messages.map(message => {
    if (message.role === 'assistant' && Array.isArray(message.content)) {
      return { ...message, content: message.content.map(part => part.type === 'tool-call'
        ? { ...part, toolName: rename(part.toolName) } : part) };
    }
    if (message.role === 'tool') {
      return { ...message, content: message.content.map(part => part.type === 'tool-result'
        ? { ...part, toolName: rename(part.toolName) } : part) };
    }
    return message;
  });
}

/** The legacy AI SDK executor uses the same provider-facing catalog as Core.
 * Keep the original wrapped executor (approval, hooks and journal) rather
 * than looking up executors by the provider name. Reject hidden tool names
 * before approval or side effects even if a provider ignores schema.
 */
export function legacyModelToolSet(tools: Record<string, any>) {
  const { definitions, hostName, validateModelCall } = modelToolDefinitions(tools);
  const executableTools = Object.fromEntries(Object.entries(definitions).map(([name, definition]) => {
    const original = tools[hostName(name)];
    if (typeof original.execute !== 'function') return [name, definition];
    return [name, {
      ...definition,
      execute: async (input: unknown, options: unknown) => {
        try { validateModelCall(name, input); }
        catch (error) { return { error: (error as Error).message }; }
        return original.execute(input, options);
      },
    }];
  }));
  return { tools: executableTools, hostName };
}
