// Whole-file source migration from restored-src/src/tools/GrepTool/prompt.ts.
// Host adaptation: existing Ocean schemas, exposed tools and security are authoritative.
// Upstream redistribution rights have not been independently verified.
import { BUILTIN_TOOL_NAMES } from '@ocean/contracts'
import { BASH_TOOL_NAME } from '../BashTool/toolName.js'

export const GREP_TOOL_NAME = BUILTIN_TOOL_NAMES.Grep

export function getDescription(agentName?: string): string {
  return `A powerful search tool built on native ripgrep for authorized file contents.

  Usage:
  - Prefer ${GREP_TOOL_NAME} for content search tasks when exposed and suitable, rather than shell grep or rg via ${BASH_TOOL_NAME}. Never use shell search to bypass a denied operation.
  - Supports full regex syntax (e.g., "log.*Error", "function\\s+\\w+")
  - Filter files with glob parameter (e.g., "*.js", "**/*.tsx") or type parameter (e.g., "js", "py", "rust")
  - Output modes: "content" shows matching lines, "files_with_matches" shows only file paths (default), "count" shows match counts
  ${agentName ? `- For open-ended searches, consider ${agentName} if suitable.` : ''}
  - Patterns use ripgrep regex syntax. Use \`multiline: true\` for cross-line matches and context / -A / -B / -C to show nearby lines in content mode. Use head_limit and offset to page results; 0 requests all results within the output budget.
`
}
