/**
 * Shared local tool layer for Ocean hosts (CLI today, Desktop next).
 *
 * Tool implementations, the host contract, and the permission/sandbox
 * support they depend on live here so every host runs the same engine and
 * configuration. Host-specific assembly (skills, MCP, memory, web, LSP,
 * task plan) stays in the host app.
 */
export * from './host.js';
export { executeTool, LocalTool, type LocalToolResponse, type ToolErrorCode, type ToolExecutionContext } from './tools/base.js';
export { createBashTool, createFileWriteTool, createFileEditTool, createFilePatchTool, describeShellFailure } from './tools/core-tools.js';
export { createPowerShellTool, resolvePowerShellCommandSegments, checkPowerShellSubcommandPolicy, resolvePowerShellExecutable } from './tools/powershell.js';
export { createFileReadTool, createNotebookReadTool } from './tools/FileReadTool/FileReadTool.js';
export { createGlobTool } from './tools/GlobTool/GlobTool.js';
export { createGrepTool } from './tools/GrepTool/GrepTool.js';
export { createNotebookEditTool } from './tools/notebook-edit.js';
export { createCheckpointTool } from './tools/checkpoint.js';
export { createPreviewTool, previewManager, type PreviewResult } from './tools/preview.js';
export { DevServerManager, DevServerError, type DevServerInfo } from './tools/dev-server.js';
export { createGitAgentTool, gitPullCommand } from './tools/local/git-agent.js';
export { createWorktreeTools, worktreeCreationParams, worktreeRemovalParams, type WorktreeBinding, type WorktreeStorage } from './tools/local/worktree.js';
export { GitTool, buildGitArgs, type GitParams } from './tools/local/git.js';
export { FileEditTool } from './tools/local/file-edit.js';
export { createCliToolHost } from './tools/core-tool-adapter.js';
export { summarizeTools, formatToolList, type ToolSummary } from './tools/tool-list.js';
export { PermissionPolicy, defaultSessionPermissionGrants } from './utils/permission-policy.js';
export { createReadFileStateScope, type ReadFileStateFor } from './utils/fileStateScope.js';
export { NotebookSnapshots } from './utils/notebook-snapshots.js';
export { Checkpoints } from './utils/checkpoints.js';

/**
 * Model-facing names of the local tools this package provides, in the
 * order hosts register them. Hosts may add their own tools on top; this
 * list is the shared local surface only.
 */
export const LOCAL_TOOL_NAMES = [
  'checkpoint',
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
  'EnterWorktree',
  'ExitWorktree',
] as const;

export type LocalToolName = typeof LOCAL_TOOL_NAMES[number];
