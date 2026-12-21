import { z } from 'zod';

export const chatMessagePartSchema = z
  .object({
    type: z.string().min(1),
    name: z.string().min(1).optional(),
    text: z.string().optional(),
  })
  .passthrough();

/**
 * A cloud attachment is referenced, never inlined, at ingress: the bytes
 * already landed on Gateway disk via POST /api/upload and the Worker
 * resolves the reference when building the model request (A1). The url
 * must be a local upload path — external URLs would be an SSRF vector
 * and `..` segments a path-traversal vector, so both are rejected here.
 */
export const attachmentRefSchema = z.object({
  name: z.string().min(1).max(255),
  contentType: z.string().min(1).max(255),
  url: z.string().regex(/^\/public\/uploads\/[A-Za-z0-9._-]+$/),
});

export type AttachmentRef = z.infer<typeof attachmentRefSchema>;

export const chatMessageSchema = z
  .object({
    id: z.string().optional(),
    role: z.enum(['system', 'user', 'assistant', 'tool']),
    content: z.string().optional(),
    parts: z.array(chatMessagePartSchema).optional(),
    parentId: z.string().nullable().optional(),
    experimental_attachments: z.array(attachmentRefSchema).max(10).optional(),
  })
  .passthrough();

export type ChatMessage = z.infer<typeof chatMessageSchema>;

export const reasoningEffortSchema = z.enum(['low', 'high', 'max']);
export type ReasoningEffort = z.infer<typeof reasoningEffortSchema>;

export const chatRequestSchema = z
  .object({
    id: z.string().optional(),
    text: z.string().min(1).optional(),
    messages: z.array(chatMessageSchema).optional(),
    modelId: z.string().min(1).optional(),
    reasoningEffort: reasoningEffortSchema.optional(),
    interactionMode: z.enum(['manual', 'auto', 'bypass']).optional(),
    // Unified entry: main model may escalate chat to a work task.
    // Absent/true = allowed (default on); false = chat only, no tools.
    autoEscalation: z.boolean().optional(),
    // Incognito (A5): no session row, no history persistence, no memory
    // read/write. Client keeps the transcript and resends it each turn.
    incognito: z.boolean().optional(),
    planOnly: z.boolean().optional(),
    reviewBeforeExecution: z.boolean().optional(),
    model: z.string().min(1).optional(),
    sessionId: z.string().min(1).nullable().optional(),
    parentId: z.string().min(1).nullable().optional(),
    nonInteractive: z.boolean().optional(),
    sdkApproval: z.boolean().optional(),
    toolNames: z.array(z.string().min(1)).optional(),
    systemPrompt: z.string().max(256 * 1024).optional(),
    appendSystemPrompt: z.string().max(256 * 1024).optional(),
    maxTurns: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
    skillId: z.string().min(1).optional(),
    skillIds: z.array(z.string().min(1)).optional(),
    activeSkills: z.array(z.string().min(1)).optional(),
    skills: z.array(z.string().min(1)).optional(),
    search: z.boolean().optional(),
    knowledge: z.boolean().optional(),
    trigger: z.string().optional(),
    messageId: z.string().optional(),
  })
  .passthrough()
  .refine(
    request => Boolean(request.text || request.messages?.length),
    { message: 'Either text or at least one message is required' },
  );

export type ChatRequest = z.infer<typeof chatRequestSchema>;

export const generateTitleRequestSchema = z.object({
  message: z.string().min(1),
  modelId: z.string().min(1).optional(),
});

export const autocompleteRequestSchema = z.object({
  prefix: z.string(),
});
