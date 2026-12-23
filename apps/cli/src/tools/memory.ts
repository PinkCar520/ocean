import { z } from 'zod';
import type { ToolDefinition } from '../types.js';
import { readProjectMemory, updateProjectMemory } from '@ocean/local-tools/utils/project-context.js';
import { sensitiveMemoryReason } from '@ocean/core';

const keySchema = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const schema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('list') }),
  z.object({ action: z.literal('save'), key: keySchema, text: z.string().trim().min(1).max(4096) }),
  z.object({ action: z.literal('forget'), key: keySchema }),
]);

export function createMemoryTool(): ToolDefinition<z.infer<typeof schema>> {
  return {
    name: 'project_memory',
    description: 'List, save or forget Ocean project notes for future sessions. Save durable project facts or preferences proactively when you learn them, and whenever the user asks you to remember something; forget on request. Never store credentials, sensitive personal topics (health, religion, politics, race/ethnicity, sexual orientation), or other sensitive content.',
    inputSchema: schema,
    async execute(input, context) {
      if (input.action === 'list') return { notes: readProjectMemory(context.cwd) };
      if (input.action === 'save') {
        const sensitive = sensitiveMemoryReason(input.text);
        if (sensitive) {
          return { key: input.key, saved: false, error: `Refused to store memory: it appears to contain ${sensitive}. Sensitive content is never saved to memory.` };
        }
      }
      const notes = await updateProjectMemory(context.cwd, input.key, input.action === 'save' ? input.text : undefined);
      return { key: input.key, saved: input.action === 'save', count: notes.length };
    },
  };
}
