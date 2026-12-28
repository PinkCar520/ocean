import { z } from 'zod';
import type { ToolDefinition } from '../types.js';
import { readProjectMemory, updateProjectMemory } from '@ocean/local-tools/utils/project-context.js';
import {
  hardBlockedMemoryReason,
  memorySensitiveTopicGuidance,
  MEMORY_HARD_BLOCK_GUIDANCE,
  SENSITIVE_TOPIC_MEMORY_REFUSAL,
  SENSITIVE_TOPIC_MEMORY_SAVED_NOTICE,
} from '@ocean/core';

const keySchema = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const schema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('list') }),
  z.object({
    action: z.literal('save'),
    key: keySchema,
    text: z.string().trim().min(1).max(4096),
    // Model judgment, host-enforced: mark facts about sensitive
    // personal topics; the user's switch decides whether they store.
    sensitiveTopic: z.boolean().optional(),
  }),
  z.object({ action: z.literal('forget'), key: keySchema }),
]);

export function createMemoryTool(options: {
  /** Live read of the user's sensitive-topic switch (default off). */
  sensitiveTopicsEnabled?: () => boolean;
  /** Home holding ~/.ocean/memory; defaults to the real home. */
  home?: string;
} = {}): ToolDefinition<z.infer<typeof schema>> {
  const sensitiveTopicsEnabled = options.sensitiveTopicsEnabled ?? (() => false);
  return {
    name: 'project_memory',
    description: 'List, save or forget Ocean project notes for future sessions. Save durable project facts or preferences proactively when you learn them, and whenever the user asks you to remember something; forget on request. '
      + memorySensitiveTopicGuidance(sensitiveTopicsEnabled())
      + ' ' + MEMORY_HARD_BLOCK_GUIDANCE,
    inputSchema: schema,
    async execute(input, context) {
      if (input.action === 'list') return { notes: readProjectMemory(context.cwd, options.home) };
      if (input.action === 'save') {
        // Hard floor first: credentials/IDs are refused even when the
        // sensitive-topic switch is on, and the user is told.
        const hardBlocked = hardBlockedMemoryReason(input.text);
        if (hardBlocked) {
          return { key: input.key, saved: false, error: `Refused to store memory: it appears to contain ${hardBlocked}. This is never saved to memory, even with sensitive-topic memory on; tell the user it was not stored.` };
        }
        if (input.sensitiveTopic && !sensitiveTopicsEnabled()) {
          return { key: input.key, saved: false, sensitiveTopic: true, error: SENSITIVE_TOPIC_MEMORY_REFUSAL };
        }
      }
      const notes = await updateProjectMemory(context.cwd, input.key, input.action === 'save' ? input.text : undefined, options.home);
      return {
        key: input.key,
        saved: input.action === 'save',
        count: notes.length,
        ...(input.action === 'save' && input.sensitiveTopic
          ? { sensitiveTopic: true, notice: SENSITIVE_TOPIC_MEMORY_SAVED_NOTICE }
          : {}),
      };
    },
  };
}
