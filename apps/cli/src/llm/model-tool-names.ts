import type { ModelMessage } from 'ai';
import { z } from 'zod';

// Transitional read/worktree surface only. The original host/RPC schema is
// deliberately unchanged for old consumers and durable invocation recovery.
const legacyGitModelInput = z.object({
  action: z.enum(['status', 'log', 'diff', 'branch', 'worktree_list']),
  args: z.string().optional().describe('Read-only Git options'),
  paths: z.array(z.string()).optional().describe('Repository-relative paths for diff'),
}).strict();

/** Claude Code reference tool names at the provider boundary only.
 * Stable host IDs still drive permissions, Skills, journals, Hooks and RPC.
 * Do not expose two names for the same host executor. */
export function modelToolName(hostName: string): string {
  switch (hostName) {
    case 'bash': return 'Bash';
    case 'powershell': return 'PowerShell';
    default: return hostName;
  }
}

export function modelToolDefinitions(tools: Record<string, any>) {
  const definitions: Record<string, any> = Object.create(null);
  const names = new Map<string, string>();
  for (const [hostName, tool] of Object.entries(tools)) {
    const name = modelToolName(hostName);
    if (names.has(name)) throw new Error('Conflicting model tool name: ' + name);
    const { execute: _execute, ...definition } = tool;
    names.set(name, hostName);
    definitions[name] = hostName === 'local_git' ? {
      ...definition,
      description: 'Legacy read-only Git inspection (including plan mode). Use Bash or PowerShell for normal Git operations and EnterWorktree/ExitWorktree for session worktree lifecycle when available.',
      inputSchema: legacyGitModelInput,
    } : definition;
  }
  return {
    definitions,
    // Unrecognized names remain unknown to the host. In particular a provider
    // cannot gain access to a host tool absent from this request's catalog.
    hostName: (name: string) => names.get(name) ?? name,
    // Providers can ignore a published schema. Prevent a model-originated
    // structured mutation from reaching the broader legacy host executor.
    validateModelCall: (name: string, input: unknown) => {
      if ((names.get(name) ?? name) === 'local_git' && !legacyGitModelInput.safeParse(input).success) {
        throw new Error('Legacy local_git supports only read-only inspection. Use Bash or PowerShell for ordinary Git operations and the dedicated worktree tools for session lifecycle.');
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
 * than looking up executors by the provider name. Reject invalid legacy Git
 * mutations before approval or side effects even if a provider ignores schema.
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
