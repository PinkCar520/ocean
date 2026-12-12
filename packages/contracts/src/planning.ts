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
// Explicit public types keep the UI boundary typed even when a consumer
// resolves Zod through a different workspace declaration path.
export interface AskUserQuestionOption {
  label: string;
  description: string;
  preview?: string;
}
export interface AskUserQuestion {
  question: string;
  header: string;
  options: AskUserQuestionOption[];
  multiSelect: boolean;
}
export interface AskUserQuestionInput {
  questions: AskUserQuestion[];
}

/** Durable host-only document. Never accept this as model input or a create-Run option. */
export const hostedPlanStateSchema = z.object({
  runId: z.string().min(1), sessionId: z.string().min(1), path: z.string().min(1),
  policyVersion: z.string().min(1), revision: z.number().int().nonnegative(),
  content: z.string().nullable(), digest: z.string().regex(/^[a-f0-9]{64}$/).nullable(),
}).strict();
export type HostedPlanState = z.infer<typeof hostedPlanStateSchema>;
export const hostedPlanReadSchema = z.object({
  file_path: z.string().min(1), offset: z.number().int().nonnegative().max(1_000_000).optional(),
  limit: z.number().int().positive().max(16000).optional(),
}).strict();
export const hostedPlanWriteSchema = z.object({ path: z.string().min(1), content: z.string().max(16000) }).strict();
export const hostedPlanEditSchema = z.object({
  path: z.string().min(1), old_string: z.string().min(1).max(16000),
  new_string: z.string().max(16000), replace_all: z.boolean().optional(),
}).strict();

/** Answers are provided by the trusted interaction host, never by the model. */
export const askUserAnswerMapSchema = z.record(z.string(), z.union([
  z.string().trim().min(1).max(2000),
  z.array(z.string().trim().min(1).max(200)).min(1).max(4),
]));
export type AskUserAnswers = z.infer<typeof askUserAnswerMapSchema>;
export const askUserQuestionResponseSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('answered'), answers: askUserAnswerMapSchema }).strict(),
  z.object({ status: z.literal('dismissed') }).strict(),
]);
export type AskUserQuestionResponse = z.infer<typeof askUserQuestionResponseSchema>;
