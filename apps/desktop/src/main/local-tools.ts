import { LOCAL_TOOL_NAMES, type LocalToolName } from '@ocean/local-tools'

/**
 * Shared local tool surface available to the Desktop host.
 *
 * The workspace host process registers the file/shell/git subset below
 * for workspace-bound local runs; worktree tools and checkpoint stay
 * out for now. Nothing here executes a tool.
 */
export const desktopLocalToolNames: readonly LocalToolName[] = LOCAL_TOOL_NAMES

export const desktopHostedToolNames = [
  'preview',
  'bash',
  'powershell',
  'file_read',
  'NotebookRead',
  'file_write',
  'file_edit',
  'file_patch',
  'NotebookEdit',
  'grep',
  'glob',
  'local_git',
  'project_memory',
  'lsp',
  'web_fetch',
  'activate_skill',
  'EnterPlanMode',
  'ExitPlanMode',
  'AskUserQuestion'
] as const
// project_memory, lsp, web_fetch, activate_skill and the plan/question
// tools are host-registered (CLI/Core tools), not part of the shared
// @ocean/local-tools surface above. web_search joins only when a search
// endpoint is configured; MCP (mcp__*) and delegate_task appear when
// servers/subagent definitions exist.
