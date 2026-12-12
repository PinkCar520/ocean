import { z } from 'zod';
import { askUserQuestionInputSchema } from '@ocean/contracts';
import { AskUserQuestionTool } from '@ocean/core';

export const PROPOSE_PLAN = 'propose_plan';
export const proposalSchema = z.object({ text: z.string().min(1).max(64000) }).strict();

// Legacy persisted inquiry and plan-review transport name, not a model tool.
export const RUN_INQUIRY_TOOL = 'ask_user';
export const isRunInquiryTool = (name: string) => name === RUN_INQUIRY_TOOL || name === AskUserQuestionTool.name;
export const runInquirySchema = z.object({
  description: z.string().trim().max(500).optional(),
  inquiries: z.array(z.object({
    id: z.string().trim().min(1).max(40),
    header: z.string().trim().min(1).max(80),
    question: z.string().trim().min(1).max(500),
    type: z.enum(['single_select', 'multi_select', 'text']),
    options: z.array(z.string().trim().min(1).max(200)).min(2).max(4).optional(),
    optionDetails: z.array(z.object({ label: z.string(), description: z.string(), preview: z.string().optional() }).strict()).max(4).optional(),
  }).strict()).min(1).max(4),
}).strict().refine(({ inquiries }) =>
  new Set(inquiries.map(q => q.id)).size === inquiries.length &&
  new Set(inquiries.map(q => q.question)).size === inquiries.length &&
  inquiries.every(q => q.type === 'text' ? !q.options : q.options && new Set(q.options).size === q.options.length),
);

export const runInquiryResponseSchema = z.discriminatedUnion('status', [
  z.object({
    status: z.literal('answered'),
    answers: z.record(z.string(), z.union([z.string().trim().min(1).max(2000), z.array(z.string().trim().min(1).max(200)).min(1).max(4)])),
  }).strict(),
  z.object({ status: z.literal('dismissed') }).strict(),
]);

// Only the host constructs these records. The model-facing ask_user schema
// deliberately does not accept a planReview field.
export const planReviewSchema = z.object({
  planReview: z.object({
    text: z.string().min(1).max(64000),
    digest: z.string().regex(/^[a-f0-9]{64}$/),
  }).strict(),
  inquiries: z.tuple([]),
}).strict();
export const storedInquirySchema = z.union([runInquirySchema, planReviewSchema]);

/** Project the canonical model input onto existing UI transport without
 * changing the persisted model tool name/input or replaying a user answer. */
export function parseStoredRunInquiry(name: string, input: unknown): ReturnType<typeof storedInquirySchema.safeParse> {
  if (name === AskUserQuestionTool.name) {
    const parsed = askUserQuestionInputSchema.safeParse(input);
    if (!parsed.success) return storedInquirySchema.safeParse(null);
    return storedInquirySchema.safeParse({ inquiries: parsed.data.questions.map((q, index) => ({
      id: 'q' + (index + 1), header: q.header, question: q.question,
      type: q.multiSelect ? 'multi_select' : 'single_select',
      options: q.options.map(o => o.label), optionDetails: q.options,
    })) });
  }
  return storedInquirySchema.safeParse(name === RUN_INQUIRY_TOOL ? input : null);
}
