// Whole reference file migration input: restored-src/src/tools/GlobTool/GlobTool.ts.
// Ocean adapts ToolDef/ToolUseContext and UI to its existing Host contract.
// Native ripgrep engine and upstream redistribution rights remain unverified.
import { z } from 'zod/v4'
import { relative, resolve } from 'node:path'
import type { ToolContext, ToolResult } from '../../host.js'
import { createUIKit } from '@ocean/contracts'
import { glob } from '../../utils/glob.js'
import { lazySchema } from '../../utils/lazySchema.js'
import { DESCRIPTION, GLOB_TOOL_NAME } from './prompt.js'

const inputSchema = lazySchema(() =>
  z.strictObject({
    pattern: z.string().describe('The glob pattern to match files against'),
    path: z
      .string()
      .optional()
      .describe(
        'The directory to search in. If not specified, the current working directory will be used. IMPORTANT: Omit this field to use the default directory. DO NOT enter "undefined" or "null" - simply omit it for the default behavior. Must be a valid directory path if provided.',
      ),
  }),
)
type Input = z.infer<ReturnType<typeof inputSchema>>

const outputSchema = lazySchema(() =>
  z.object({
    durationMs: z
      .number()
      .describe('Time taken to execute the search in milliseconds'),
    numFiles: z.number().describe('Total number of files found'),
    filenames: z
      .array(z.string())
      .describe('Array of file paths that match the pattern'),
    truncated: z
      .boolean()
      .describe('Whether results were truncated (limited to 100 files)'),
  }),
)
type OutputSchema = ReturnType<typeof outputSchema>

export type Output = z.infer<OutputSchema>

// Reference ToolDef metadata and operation, with the Host-owned permission
// decision and rendering supplied by the existing ToolRuntime.
export const GlobTool = {
  name: GLOB_TOOL_NAME,
  searchHint: 'find files by name pattern or wildcard',
  maxResultSizeChars: 100_000,
  description: DESCRIPTION,
  get inputSchema() { return inputSchema() },
  get outputSchema() { return outputSchema() },
  isConcurrencySafe() { return true },
  isReadOnly() { return true },
  toAutoClassifierInput(input: Input) { return input.pattern },
  isSearchOrReadCommand() { return { isSearch: true, isRead: false } },
  getPath(input: Input, context: ToolContext): string {
    return resolve(context.cwd, input.path ?? '.')
  },
  extractSearchText({ filenames }: Output) {
    return filenames.join('\n')
  },
  async call(input: Input, context: ToolContext, canRead?: (file: string) => boolean): Promise<{ data: Output }> {
    const start = Date.now()
    const limit = context.referenceDiscovery ? Number.MAX_SAFE_INTEGER : 100
    const { files, truncated, searchRoot } = await glob(
      input.pattern, GlobTool.getPath(input, context),
      { limit, offset: 0 }, context, canRead,
    )
    // Ocean's @ discovery and tool result contract use paths relative to the
    // selected search directory, not the process cwd.
    const filenames = files.map(file => relative(searchRoot, file))
    const output: Output = {
      filenames, durationMs: Date.now() - start,
      numFiles: filenames.length, truncated,
    }
    return { data: output }
  },
  mapToolResultToToolResultBlockParam(output: Output, toolUseID: string) {
    if (output.filenames.length === 0) {
      return {
        tool_use_id: toolUseID,
        type: 'tool_result',
        content: 'No files found',
      }
    }
    return {
      tool_use_id: toolUseID,
      type: 'tool_result',
      content: [
        ...output.filenames,
        ...(output.truncated
          ? [
              '(Results are truncated. Consider using a more specific path or pattern.)',
            ]
          : []),
      ].join('\n'),
    }
  },
}

/** The single production Glob executor. The Host adapter preserves Ocean's
 * ToolResult envelope (used by @ discovery and rendering), not a second
 * search implementation. */
export function createGlobTool(canRead?: (file: string) => boolean) {
  return {
    // The remaining internal identity cutover is P01 work; the provider
    // already exposes the canonical name via the shared catalog.
    name: 'glob',
    description: GlobTool.description,
    inputSchema: GlobTool.inputSchema,
    async execute(input: Input, context: ToolContext): Promise<ToolResult> {
      try {
        const { data } = await GlobTool.call(input, context, canRead)
        const output = GlobTool.mapToolResultToToolResultBlockParam(data, '').content
        return {
          data: { files: data.filenames, count: data.numFiles, durationMs: data.durationMs,
            ...(data.truncated && { truncated: true, message: 'More files matched; narrow the glob pattern or search path.' }) },
          ui: createUIKit({ version: 2, uiType: 'code_block', props: { command: 'glob ' + JSON.stringify(input.pattern), output,
            status: data.numFiles ? 'success' : 'warning', language: 'text' } }),
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        return { data: null, error: message,
          ui: createUIKit({ version: 2, uiType: 'code_block', props: { command: 'glob ' + JSON.stringify(input.pattern),
            output: message, status: 'error', language: 'text' } }) }
      }
    },
  }
}
