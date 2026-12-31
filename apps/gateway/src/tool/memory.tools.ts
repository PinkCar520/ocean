import { z } from 'zod';
import type { PrismaClient } from '@prisma/client';
import {
  MAX_MEMORY_CONTENT_CHARS,
  MemoryRejectedError,
  forgetMemory,
  listMemories,
  memoryCitation,
  memoryGloballyEnabled,
  saveMemory,
  searchMemories,
} from '../life/memory-store';
import {
  detectExplicitRememberRequest,
  memorySourceForDomain,
} from '../life/memory-policy';
import {
  MEMORY_SENSITIVE_TOPIC_MARKING_GUIDANCE,
  MEMORY_HARD_BLOCK_GUIDANCE,
  SENSITIVE_TOPIC_MEMORY_SAVED_NOTICE,
} from '@ocean/core';
import { TerminalToolError, Tool } from './tool.types';

const schema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('list') }),
  z.object({
    action: z.literal('search'),
    query: z.string().trim().min(1).max(500),
    limit: z.number().int().min(1).max(20).optional(),
  }),
  z.object({
    action: z.literal('save'),
    content: z.string().trim().min(1).max(MAX_MEMORY_CONTENT_CHARS),
    type: z.enum(['note', 'reminder', 'preference', 'diary']).optional(),
    tags: z.array(z.string().trim().min(1).max(64)).max(8).optional(),
    // Model judgment, host-enforced: mark sensitive personal topics;
    // the user's switch decides whether they store.
    sensitiveTopic: z.boolean().optional(),
    // Visibility domain (main dialogue only; other surfaces are
    // clamped server-side to the domain they may see).
    visibility: z.enum(['life', 'work']).optional(),
    // Model claim that the user explicitly asked to remember this
    // fact. Never trusted as-is: the server re-derives explicitness
    // from the owner's turn text before adjudication.
    explicitUserRequest: z.boolean().optional(),
    confidence: z.number().min(0).max(1).optional(),
  }),
  z.object({
    action: z.literal('forget'),
    id: z.string().min(1).optional(),
    query: z.string().trim().min(1).max(500).optional(),
  }),
]);

/**
 * memory —— 统一长期记忆工具（docs/specs/memory.md）：主对话、设备感知
 * 回合与代码/工作任务回合共用同一工具、同一存储与同一裁决，
 * 域过滤由 Worker 盖章的 memoryDomain 决定，不信任模型入参。
 * 写入先成候选经裁决：store 落生效行，ask 落待确认行并明示未
 * 生效，reject 不落库。全局开关关时工具不暴露（run 层移除），
 * 此处再查一次防开关中途关闭后仍写入。
 */
export function createMemoryTool(prisma: PrismaClient): Tool {
  return {
    name: 'memory',
    // The switch state itself rides the injection guidance (it can
    // change mid-session); the description states the marking duty
    // and the hard floor, which never change.
    description:
      'Long-term memory of this user across sessions. action "save": store one short durable fact (preference, decision, stable personal/project fact) — do this proactively when you learn such a fact, and whenever the user asks you to remember something (then set explicitUserRequest true). action "search": find memories relevant to a query, with citation handles. action "forget": delete memories by id or by text query when the user asks to forget. action "list": show all saved memories visible to this turn. '
      + MEMORY_SENSITIVE_TOPIC_MARKING_GUIDANCE
      + ' ' + MEMORY_HARD_BLOCK_GUIDANCE,
    inputSchema: schema,
    effect: 'idempotent-write',
    async execute(input, ctx) {
      if (!ctx?.userId) throw new TerminalToolError('memory requires run context');
      const args = schema.parse(input);
      const domain = ctx.memoryDomain ?? 'chat';
      try {
        // Pause semantics: list/search/save are gated by the global
        // switch and the turn stamp (session off / incognito /
        // side chat); forget survives a global pause (deleting
        // stays available) but not a no-memory turn.
        const globallyEnabled = await memoryGloballyEnabled(prisma, ctx.userId);
        const enabled = globallyEnabled && ctx.memoryEnabled !== false;
        if (args.action === 'list' || args.action === 'search') {
          if (!enabled) {
            return {
              memories: [],
              error: 'Memory is turned off in settings; saved memories are kept but not used.',
            };
          }
          if (args.action === 'search') {
            const hits = await searchMemories(
              prisma, ctx.userId, args.query, domain, args.limit ?? 5,
            );
            return { memories: hits };
          }
          const memories = await listMemories(prisma, ctx.userId, domain);
          return {
            memories: memories.map((memory) => ({
              id: memory.id,
              content: memory.content,
              type: memory.type,
              tags: memory.tags,
              source: memory.source ?? 'chat',
              visibility: memory.visibility ?? 'life',
              citation: memoryCitation(memory),
            })),
          };
        }
        if (args.action === 'save' && !enabled) {
          return { saved: false, error: 'Memory is turned off in settings; nothing was stored.' };
        }
        if (args.action === 'save') {
          const { memory, deduplicated, adjudication } = await saveMemory(
            prisma, ctx.userId,
            {
              ...args,
              // Server-side verdict, not the model's self-report:
              // explicit only when the owner's own words ask to
              // remember. An unverified claim adjudicates as
              // automatic write-back (pends when confirmation is
              // required) instead of overriding the switches.
              explicitUserRequest: detectExplicitRememberRequest(ctx.userRequest),
              source: memorySourceForDomain(domain),
              domain,
              authorizedAutoWrite: enabled && ctx.memoryEnabled !== false,
              sessionId: ctx.sessionId,
              runId: ctx.runId,
            },
          );
          return {
            saved: true,
            id: memory.id,
            deduplicated,
            decision: adjudication.decision,
            source: memory.source,
            visibility: memory.visibility,
            citation: memoryCitation(memory),
            ...(args.sensitiveTopic
              ? {
                  sensitiveTopic: true,
                  notice: SENSITIVE_TOPIC_MEMORY_SAVED_NOTICE,
                }
              : {}),
          };
        }
        if (ctx.memoryEnabled === false && globallyEnabled) {
          return {
            forgotten: 0,
            ids: [],
            error: 'Memory is off for this turn; nothing was deleted.',
          };
        }
        const result = await forgetMemory(prisma, ctx.userId, args, domain);
        return { forgotten: result.deleted, ids: result.ids };
      } catch (error) {
        if (error instanceof MemoryRejectedError) {
          return {
            saved: false,
            decision: error.decision,
            reason: error.reason,
            ...(error.pendingId ? { pendingId: error.pendingId } : {}),
            error: error.message,
          };
        }
        throw error;
      }
    },
  };
}
