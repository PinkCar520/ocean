import { z } from 'zod/v4';
import { lazySchema } from '../../utils/lazySchema.js';
import { semanticNumber } from '../../utils/semanticNumber.js';
import { PDF_MAX_PAGES_PER_READ } from '../../constants/apiLimits.js';
import { MAX_LINES_TO_READ } from './prompt.js';

/** Reference Read input at the provider boundary; the Host owns authorization. */
export const readModelInputSchema = lazySchema(() => z.strictObject({
  file_path: z.string().min(1).describe('The absolute path to the file to read'),
  offset: semanticNumber(z.number().int().nonnegative().max(1_000_000).optional()).describe(
    'The one-based line number to start reading from. Only provide if the file is too large to read at once.',
  ),
  limit: semanticNumber(z.number().int().positive().max(MAX_LINES_TO_READ).optional()).describe(
    'The number of lines to read. Only provide if the file is too large to read at once.',
  ),
  pages: z.string().max(32).optional().describe(
    `Page range for PDF files (e.g., "1-5", "3", "10-20"). Only applicable to PDF files. Maximum ${PDF_MAX_PAGES_PER_READ} pages per request.`,
  ),
}));

/** Strict validation precedes Host permission evaluation. */
export function readModelInputToHost(input: unknown) {
  const {file_path, offset, ...rest} = readModelInputSchema().parse(input);
  return {path: file_path, ...rest, ...(offset === undefined ? {} : {offset: offset === 0 ? 0 : offset - 1})};
}

/** Project historical Host calls without rewriting the durable transcript. */
export function readHostInputToModel(input: unknown): unknown {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return input;
  const {path, offset, ...rest} = input as Record<string, unknown>;
  if (typeof path !== 'string') return input;
  return {file_path: path, ...rest, ...(typeof offset === 'number' ? {offset:offset+1} : {})};
}
