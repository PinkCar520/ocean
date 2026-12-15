import { asSchema } from 'ai';
import { InvalidToolInput, type RuntimeHost, type ToolDescriptor, type ToolInvocation } from '@ocean/core';
import type { ToolContext } from '../types.js';

/** Adapt existing CLI AI SDK tool definitions without moving local effects to Gateway. */
export function createCliToolHost(tools: Record<string, any>, manualInvocation?: (invocation: ToolInvocation) => boolean,
  forkSkill?: (invocation: ToolInvocation, ...args: Parameters<NonNullable<ToolContext['skillFork']>>) => ReturnType<NonNullable<ToolContext['skillFork']>>, signal?: AbortSignal): {
  host: RuntimeHost;
  resolveTool(name: string): ToolDescriptor | undefined;
} {
  const resolveTool = (name: string): ToolDescriptor | undefined => {
    const tool = tools[name];
    if (!tool || typeof tool.execute !== 'function' || !tool.inputSchema) return undefined;
    return {
      name,
      host: 'local',
      validate: async input => {
        const validator = asSchema(tool.inputSchema).validate;
        if (!validator) throw new Error(`Tool ${name} has no input validator`);
        const parsed = await validator(input);
        if (!parsed.success) {
          // Validator messages may contain user values. Report only safe schema paths and issue categories.
          const issues = (parsed.error as { issues?: Array<{ path?: unknown[]; code?: string; expected?: string; minimum?: unknown; maximum?: unknown }> }).issues;
          const details = issues?.slice(0, 5).map(issue => {
            const path = issue.path?.map(part => typeof part === 'string' && /^[A-Za-z_][A-Za-z0-9_]{0,39}$/.test(part) ? part
              : typeof part === 'number' ? String(part) : '[field]').join('.') || 'input';
            const expected = typeof issue.expected === 'string' && /^[a-z]+$/.test(issue.expected) ? 'expected ' + issue.expected
              : issue.code === 'too_small' && typeof issue.minimum === 'number' ? 'minimum ' + issue.minimum
              : issue.code === 'too_big' && typeof issue.maximum === 'number' ? 'maximum ' + issue.maximum
              : 'does not match the schema';
            return path + ' (' + expected + ')';
          });
          throw new InvalidToolInput(`Invalid input for tool ${name}${details?.length ? '. ' + details.join(', ') : ''}. Correct the arguments and retry.`);
        }
        return parsed.value;
      },
    };
  };
  const host: RuntimeHost = {
    execute: async (invocation: ToolInvocation) => {
      const tool = tools[invocation.toolName];
      if (!tool || typeof tool.execute !== 'function') throw new Error('Unknown local tool');
      return tool.execute(invocation.input, { toolCallId: invocation.id, ...(signal && { abortSignal: signal }),
        ...(manualInvocation?.(invocation) && { skillInvocation: 'user' }),
        ...(forkSkill && invocation.toolName === 'activate_skill' && { skillFork: (...args: Parameters<NonNullable<ToolContext['skillFork']>>) => forkSkill(invocation, ...args) }) });
    },
  };
  return { host, resolveTool };
}
