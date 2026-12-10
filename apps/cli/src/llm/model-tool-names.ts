import type { ModelMessage } from 'ai';
import { z } from 'zod';

// Transitional read/worktree surface only. The original host/RPC schema is
// deliberately unchanged for old consumers and durable invocation recovery.
const legacyGitModelInput = z.object({
  action: z.enum(['status', 'log', 'diff', 'branch', 'worktree_list', 'worktree_add', 'worktree_remove', 'worktree_enter', 'worktree_leave']),
  args: z.string().optional().describe('Read-only Git options'),
  paths: z.array(z.string()).optional().describe('Repository-relative paths for diff'),
  name: z.string().optional().describe('Managed worktree name'),
  branch: z.string().optional().describe('New managed worktree branch'),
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
      description: 'Legacy Git inspection and managed worktree compatibility. Use Bash or PowerShell for Git add, commit, push, pull and GitHub CLI. This tool only supports status, log, diff, branch and managed worktree actions.',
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
        throw new Error('Legacy local_git supports only inspection and managed worktrees. Use Bash or PowerShell for ordinary Git operations.');
      }
    },
  };
}

/** Projection only: retain original tool IDs and signed provider blocks.
 * Durable transcript and tool journal continue using the internal names. */
export function projectModelToolNames(messages: readonly ModelMessage[]): ModelMessage[] {
  return messages.map(message => {
    if (message.role === 'assistant' && Array.isArray(message.content)) {
      return { ...message, content: message.content.map(part => part.type === 'tool-call'
        ? { ...part, toolName: modelToolName(part.toolName) } : part) };
    }
    if (message.role === 'tool') {
      return { ...message, content: message.content.map(part => part.type === 'tool-result'
        ? { ...part, toolName: modelToolName(part.toolName) } : part) };
    }
    return message;
  });
}
