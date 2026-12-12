import { z } from 'zod';

/** Root plan transition: the plan content is read from trusted storage, never from model arguments. */
export const planModeInputSchema = z.object({}).strict();

/** Reference AskUserQuestion shape. Model input excludes user-authored answers
 * and annotations; these can only be supplied by the interaction host. */
export const askUserQuestionOptionSchema = z.object({
  label: z.string().trim().min(1).max(200).describe('Concise choice label'),
  description: z.string().trim().min(1).max(1000).describe('Explain the choice and its trade-offs'),
  preview: z.string().max(8000).optional().describe('Optional plain-text preview'),
}).strict();
export const askUserQuestionQuestionSchema = z.object({
  question: z.string().trim().min(1).max(500),
  header: z.string().trim().min(1).max(80),
  options: z.array(askUserQuestionOptionSchema).min(2).max(4),
  multiSelect: z.boolean().default(false),
}).strict().refine(q => new Set(q.options.map(o => o.label)).size === q.options.length &&
  (!q.multiSelect || q.options.every(o => o.preview === undefined)), 'Options must be unique; previews require single select');
export const askUserQuestionInputSchema = z.object({
  questions: z.array(askUserQuestionQuestionSchema).min(1).max(4),
}).strict().refine(v => new Set(v.questions.map(q => q.question)).size === v.questions.length, 'Question texts must be unique');
export type AskUserQuestionInput = z.infer<typeof askUserQuestionInputSchema>;
