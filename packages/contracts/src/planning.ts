import { z } from 'zod';

/** Root plan transition: the plan content is read from trusted storage, never from model arguments. */
export const planModeInputSchema = z.object({}).strict();
