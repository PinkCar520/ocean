import type { ModelMessage } from 'ai';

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
    definitions[name] = definition;
  }
  return {
    definitions,
    // Unrecognized names remain unknown to the host. In particular a provider
    // cannot gain access to a host tool absent from this request's catalog.
    hostName: (name: string) => names.get(name) ?? name,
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
