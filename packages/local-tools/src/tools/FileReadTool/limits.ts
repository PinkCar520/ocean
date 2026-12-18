/**
 * Read tool output limits.  Two caps apply to text reads:
 *
 *   | limit         | default | checks                    | cost          | on overflow     |
 *   |---------------|---------|---------------------------|---------------|-----------------|
 *   | maxSizeBytes  | 256 KiB | TOTAL FILE SIZE (not out) | 1 stat        | throws pre-read |
 *   | maxTokens     | 25000   | estimated output tokens   | local tokenizer | throws post-read|
 *
 * Known mismatch: maxSizeBytes gates on total file size, not the slice.
 * Tested truncating instead of throwing for explicit-limit reads that
 * exceed the byte cap (#21841, Mar 2026).  Reverted: tool error rate
 * dropped but mean tokens rose — the throw path yields a ~100-byte error
 * tool-result while truncation yields ~25K tokens of content at the cap.
 */
// Whole-file starting point: restored-src/src/tools/FileReadTool/limits.ts.
// Ocean uses local configuration instead of Anthropic-only experiments.
import { lazySchema } from '../../utils/lazySchema.js'
import { countTextTokens } from '@ocean/core'
export const MAX_OUTPUT_SIZE = 0.25 * 1024 * 1024
export const DEFAULT_MAX_OUTPUT_TOKENS = 25000

/**
 * Env var override for max output tokens. Returns undefined when unset/invalid
 * so the caller can fall through to the default.
 */
function getEnvMaxTokens(): number | undefined {
  const override = process.env.OCEAN_FILE_READ_MAX_OUTPUT_TOKENS
  if (override) {
    const parsed = parseInt(override, 10)
    if (!isNaN(parsed) && parsed > 0) {
      return parsed
    }
  }
  return undefined
}

export type FileReadingLimits = {
  maxTokens: number
  maxSizeBytes: number
  includeMaxSizeInPrompt?: boolean
  targetedRangeNudge?: boolean
}

/**
 * Default limits for Read tool when the ToolUseContext doesn't supply an
 * override. Memoized so the local environment value is fixed at first call.
 *
 * Precedence for maxTokens: env var > DEFAULT_MAX_OUTPUT_TOKENS.
 *
 * Invalid environment values fall through to the hardcoded defaults.
 */
export const getDefaultFileReadingLimits = lazySchema((): FileReadingLimits => {
  return {
    maxSizeBytes: MAX_OUTPUT_SIZE,
    maxTokens: getEnvMaxTokens() ?? DEFAULT_MAX_OUTPUT_TOKENS,
  }
})

/**
 * Reference two-stage validation: cheap file-type estimate, then token counting
 * near the limit. Ocean counts bounded chunks with its local provider-neutral
 * tokenizer instead of an Anthropic API request. Chunk boundaries make the
 * final count an estimate, and prevent pathological long BPE runs.
 */
export function validateContentTokens(content: string, maxTokens: number, extension = ''): void {
  const ratio = ['json', 'jsonl', 'jsonc'].includes(extension) ? 2 : 4
  const rough = Math.round(content.length / ratio)
  if (!content.length || (rough <= maxTokens / 4 && Buffer.byteLength(content) <= maxTokens)) return
  let count = 0
  for (let start = 0; start < content.length;) {
    let end = Math.min(content.length, start + 2048)
    if (end < content.length && /[\uD800-\uDBFF]/.test(content[end - 1]!)) end--
    count += countTextTokens(content.slice(start, end))
    if (count > maxTokens) {
      throw new Error(`File content exceeds maximum allowed tokens (${maxTokens}; at least ${count} estimated tokens). Use offset and limit to read a smaller range.`)
    }
    start = end
  }
}
