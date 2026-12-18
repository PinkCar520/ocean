import { BUILTIN_TOOL_NAMES } from '@ocean/contracts';
import { toolUsageGuidance } from './tool-usage-guidance.js';
import type { ModelMessage } from 'ai';
import { readModelInputSchema, readModelInputToHost, readHostInputToModel } from '@ocean/local-tools/tools/FileReadTool/modelInput.js';
/** Claude Code reference tool names at the provider boundary only.
 * Stable host IDs still drive permissions, Skills, journals, Hooks and RPC.
 * Do not expose two names for the same host executor. */
export function modelToolName(hostName: string): string {
  switch (hostName) {
    case 'bash': return BUILTIN_TOOL_NAMES.Bash;
    case 'file_read': return BUILTIN_TOOL_NAMES.Read;
    case 'file_edit': return BUILTIN_TOOL_NAMES.Edit;
    case 'file_write': return BUILTIN_TOOL_NAMES.Write;
    case 'grep': return BUILTIN_TOOL_NAMES.Grep;
    case 'glob': return BUILTIN_TOOL_NAMES.Glob;
    case 'powershell': return BUILTIN_TOOL_NAMES.PowerShell;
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
    if (hostName === 'file_read') definition.inputSchema = readModelInputSchema();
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
    validateModelCall: (name: string, input: unknown) => {
      if (names.get(name) === 'file_read') readModelInputSchema().parse(input);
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
  return mapMessageToolNames(messages, modelToolName, (name, input) => name === 'file_read' ? readHostInputToModel(input) : input);
}

/** Inverse projection for legacy SDK callbacks and persisted messages. */
export function restoreHostToolNames(messages: readonly ModelMessage[], hostName: (name: string) => string): ModelMessage[] {
  return mapMessageToolNames(messages, hostName, (name, input) => {
    if (hostName(name) !== 'file_read' || name === 'file_read') return input;
    try { return readModelInputToHost(input); } catch { return input; }
  });
}

function mapMessageToolNames(messages: readonly ModelMessage[], rename: (name: string) => string, mapInput: (name: string, input: unknown) => unknown): ModelMessage[] {
  return messages.map(message => {
    if (message.role === 'assistant' && Array.isArray(message.content)) {
      return { ...message, content: message.content.map(part => part.type === 'tool-call'
        ? { ...part, toolName: rename(part.toolName), input: mapInput(part.toolName, part.input) } : part) };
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
export function hostModelToolInput(name: string, input: unknown): unknown {
  return name === 'Read' ? readModelInputToHost(input) : input;
}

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
        return original.execute(hostName(name) === 'file_read' ? readModelInputToHost(input) : input, options);
      },
    }];
  }));
  return { tools: executableTools, hostName };
}
