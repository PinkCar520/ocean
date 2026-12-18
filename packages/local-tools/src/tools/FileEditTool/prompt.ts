// Whole-file source migration from restored-src/src/tools/FileEditTool/prompt.ts.
// Host adaptation: existing Ocean schemas, exposed tools and security are authoritative.
// Upstream redistribution rights have not been independently verified.
import { BUILTIN_TOOL_NAMES } from '@ocean/contracts'
import { FILE_READ_TOOL_NAME } from '../FileReadTool/prompt.js'

export const FILE_EDIT_TOOL_NAME = BUILTIN_TOOL_NAMES.Edit

function getPreReadInstruction(): string {
  return `\n- Prefer inspecting the relevant existing file using \`${FILE_READ_TOOL_NAME}\` when that tool is exposed, before editing. `
}

export function getEditToolDescription(): string {
  return getDefaultEditDescription()
}

function getDefaultEditDescription(): string {
  return `Performs exact string replacements in files.

Usage:${getPreReadInstruction()}
- Preserve the exact indentation of file content. Do not include display line numbers or metadata in old_string or new_string.
- Prefer editing existing files when the task is a targeted change; create new files when needed by the requested task.
- Only use emojis if the user explicitly requests it. Avoid adding emojis to files unless asked.
- The edit will FAIL if \`old_string\` is not unique in the file. Either provide a larger string with more surrounding context to make it unique or use \`replace_all\` to change every instance of \`old_string\`.
- Use \`replace_all\` for replacing and renaming strings across the file. This parameter is useful if you want to rename a variable for instance.`
}
