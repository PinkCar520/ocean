// Whole-file source migration from restored-src/src/tools/FileWriteTool/prompt.ts.
// Host adaptation: existing Ocean schemas, exposed tools and security are authoritative.
// Upstream redistribution rights have not been independently verified.
import { BUILTIN_TOOL_NAMES } from '@ocean/contracts'
import { FILE_READ_TOOL_NAME } from '../FileReadTool/prompt.js'

export const FILE_WRITE_TOOL_NAME = BUILTIN_TOOL_NAMES.Write
export const DESCRIPTION = 'Write a file to the local filesystem.'

function getPreReadInstruction(): string {
  return `\n- For an existing file, inspect its contents first with ${FILE_READ_TOOL_NAME} when exposed; existing write permissions and checkpoints remain authoritative.`
}

export function getWriteToolDescription(): string {
  return `Writes a file to the local filesystem.

Usage:
- This tool will overwrite the existing file if there is one at the provided path.${getPreReadInstruction()}
- Prefer the Edit tool when exposed for modifying existing files \u2014 it only sends the diff. Only use this tool to create new files or for complete rewrites.
- Create documentation only when requested or necessary for the task.
- Only use emojis if the user explicitly requests it. Avoid writing emojis to files unless asked.`
}
