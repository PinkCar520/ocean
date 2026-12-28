import { z } from 'zod';
import type { PrismaClient } from '@prisma/client';
import {
  MAX_MEMORY_CONTENT_CHARS,
  MemoryRejectedError,
  forgetMemory,
  listMemories,
  memoryGloballyEnabled,
  saveMemory,
} from '../life/memory-store';
import {
  MEMORY_SENSITIVE_TOPIC_MARKING_GUIDANCE,
  MEMORY_HARD_BLOCK_GUIDANCE,
  SENSITIVE_TOPIC_MEMORY_SAVED_NOTICE,
} from '@ocean/core';
import { TerminalToolError, Tool } from './tool.types';

const schema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('list') }),
  z.object({
    action: z.literal('save'),
    content: z.string().trim().min(1).max(MAX_MEMORY_CONTENT_CHARS),
    type: z.enum(['note', 'reminder', 'preference', 'diary']).optional(),
    tags: z.array(z.string().trim().min(1).max(64)).max(8).optional(),
    // Model judgment, host-enforced: mark sensitive personal topics;
    // the user's switch decides whether they store.
    sensitiveTopic: z.boolean().optional(),
  }),
  z.object({
    action: z.literal('forget'),
    id: z.string().min(1).optional(),
    query: z.string().trim().min(1).max(500).optional(),
  }),
]);

/**
 * memory —— 生活记忆工具（A5）：主模型回合内自动写回 + 显式记住/忘掉，
 * 不另起付费抽取调用。写入同一 Life Space 存储，管理 UI 可见可删；
 * 敏感类内容由 memory-store 拒绝。全局开关关时工具不暴露（run 层
 * 移除），此处再查一次防开关中途关闭后仍写入。
 */
export function createMemoryTool(prisma: PrismaClient): Tool {
  return {
    name: 'memory',
    // The switch state itself rides the injection guidance (it can
    // change mid-session); the description states the marking duty
    // and the hard floor, which never change.
    description:
      'Long-term memory of this user across sessions. action "save": store one short durable fact (preference, decision, stable personal/project fact) — do this proactively when you learn such a fact, and whenever the user asks you to remember something. action "forget": delete memories by id or by text query when the user asks to forget. action "list": show all saved memories. '
      + MEMORY_SENSITIVE_TOPIC_MARKING_GUIDANCE
      + ' ' + MEMORY_HARD_BLOCK_GUIDANCE,
    inputSchema: schema,
    effect: 'idempotent-write',
    async execute(input, ctx) {
      if (!ctx?.userId) throw new TerminalToolError('memory requires run context');
      const args = schema.parse(input);
      try {
        // Pause semantics (reference: Claude memory pause keeps stored
        // memories but stops using and adding to them; deleting stays
        // available from settings and by asking to forget). So list
        // and save are gated by the global switch, forget is not.
        const enabled = await memoryGloballyEnabled(prisma, ctx.userId);
        if (args.action === 'list') {
          if (!enabled) {
            return {
              memories: [],
              error: 'Memory is turned off in settings; saved memories are kept but not used.',
            };
          }
          const memories = await listMemories(prisma, ctx.userId);
          return {
            memories: memories.map((memory) => ({
              id: memory.id,
              content: memory.content,
              type: memory.type,
              tags: memory.tags,
            })),
          };
        }
        if (args.action === 'save' && !enabled) {
          return { saved: false, error: 'Memory is turned off in settings; nothing was stored.' };
        }
        if (args.action === 'save') {
          const { memory, deduplicated } = await saveMemory(prisma, ctx.userId, args);
          return {
            saved: true,
            id: memory.id,
            deduplicated,
            ...(args.sensitiveTopic
              ? {
                  sensitiveTopic: true,
                  notice: SENSITIVE_TOPIC_MEMORY_SAVED_NOTICE,
                }
              : {}),
          };
        }
        const result = await forgetMemory(prisma, ctx.userId, args);
        return { forgotten: result.deleted, ids: result.ids };
      } catch (error) {
        if (error instanceof MemoryRejectedError) {
          return { saved: false, error: error.message };
        }
        throw error;
      }
    },
  };
}
