// Whole-file source migration from restored-src/src/tools/FileReadTool/prompt.ts.
// Host adaptation: existing Ocean schemas, exposed tools and security are authoritative.
// Upstream redistribution rights have not been independently verified.
import { BUILTIN_TOOL_NAMES } from '@ocean/contracts'
import { BASH_TOOL_NAME } from '../BashTool/toolName.js'
import { getDefaultFileReadingLimits } from './limits.js'
import { formatFileSize } from '../../utils/format.js'

// Use a string constant for tool names to avoid circular dependencies
export const FILE_READ_TOOL_NAME = BUILTIN_TOOL_NAMES.Read

export const FILE_UNCHANGED_STUB =
  'File unchanged since last read. The content from the earlier Read tool_result in this conversation is still current — refer to that instead of re-reading.'

// Preserve the existing Ocean Host/Agent/RPC read ceiling during the model contract cutover.
export const MAX_LINES_TO_READ = 1000

export const DESCRIPTION = 'Read a file from the local filesystem.'

export const LINE_FORMAT_INSTRUCTION =
  '- Text results contain the exact content and separate offset and line-count metadata.'

export const OFFSET_INSTRUCTION_DEFAULT =
  "- You can optionally specify a line offset and limit (especially handy for long files), but it's recommended to read the whole file by not providing these parameters"

export const OFFSET_INSTRUCTION_TARGETED =
  '- When you already know which part of the file you need, only read that part. This can be important for larger files.'

/**
 * Renders the Read tool prompt template.  The caller (FileReadTool) supplies
 * the runtime-computed parts.
 */
export function renderPromptTemplate(
  lineFormat: string,
  maxSizeInstruction: string,
  offsetInstruction: string,
): string {
  const limits = getDefaultFileReadingLimits()
  return `Reads a file from the local filesystem within the active Ocean read policy. A user-provided path does not override permissions. Missing or inaccessible files return an error.

Usage:
- The file_path parameter identifies the file; use an absolute path. offset starts at 1 (0 also selects the first line). Text reads are limited to ${MAX_LINES_TO_READ} lines, 100000 UTF-8 bytes on complete line boundaries, and ${limits.maxTokens} estimated tokens. For text files larger than ${formatFileSize(limits.maxSizeBytes)} specify a limit; images are limited to 20 MiB source size and notebooks to 2 MiB.
- By default, it reads up to ${MAX_LINES_TO_READ} lines starting from the beginning of the file${maxSizeInstruction}
${offsetInstruction}
${lineFormat}
- This tool reads supported PNG, JPEG, GIF, and WebP images for a model that supports image input. Images are resized and compressed to fit the output limits, with dimensions supplied for coordinate mapping.
- PDF pages can be rendered as images with poppler-utils installed. Use pages (e.g. 1-5) for at most 20 one-based pages per call. Requires image-capable model; offset and limit are not PDF parameters.
- This tool can read Jupyter notebooks (.ipynb files), with bounded cell and output content.
- This tool can only read files, not directories. To read a directory, use an ls command via the ${BASH_TOOL_NAME} tool.
- Use this tool to read authorized screenshot files. Empty text files may return empty content.`
}
