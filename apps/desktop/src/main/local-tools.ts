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
  'project_memory'
] as const
// project_memory is host-registered (CLI memory tool), not part of the
// shared @ocean/local-tools surface above.
