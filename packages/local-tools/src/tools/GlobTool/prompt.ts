// Whole-file source migration from restored-src/src/tools/GlobTool/prompt.ts.
// Host adaptation: existing Ocean schemas, exposed tools and security are authoritative.
// Upstream redistribution rights have not been independently verified.
import { BUILTIN_TOOL_NAMES } from '@ocean/contracts'
export const GLOB_TOOL_NAME = BUILTIN_TOOL_NAMES.Glob

export const DESCRIPTION = `- Bounded file pattern matching within the active read policy
- Supports glob patterns like "**/*.js" or "src/**/*.ts"
- Returns authorized matching file paths sorted by modification time (oldest first)
- Use this tool when you need to find files by name patterns
- Narrow the search root or pattern when results are truncated.`
