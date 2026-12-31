import { execFile } from 'node:child_process';
import { stat } from 'node:fs/promises';
import * as path from 'node:path';
import {
  getSandboxPlatform,
  getSandboxUnavailableReason,
  type SandboxPlatform,
  type SandboxPlatformInfo,
} from '@ocean/sandbox';
import type { PermissionPolicy } from '@ocean/local-tools/utils/permission-policy.js';
import { toAgentToolSet } from './tools/index.js';
import type { McpClientManager } from './mcp/client.js';
import type { LoadedSkill, ToolContext } from './types.js';

/**
 * Local tool surface for Desktop local execution.
 *
 * The subset is assembled through the same adapter the CLI uses
 * (toAgentToolSet) and then filtered, instead of wrapping the raw tool
 * factories: the adapter carries the path, shell and git permission
 * gates, and its execute injects the ToolContext (bound workspace as
 * cwd, session id, abort signal, sandbox policy). The permission mode
 * and auto policies it reads come from the one PermissionPolicy the
 * runtime also hands to the authorization chain, so mode, classifier
 * model and sandbox settings stay consistent within a run.
 *
 * Worktree tools stay out until the worktree batch, and the checkpoint
 * tool is not exposed to the model: checkpoint journals are written by
 * the file tools themselves and consumed host-side by turn rewind (#5),
 * whose diff-card revert callback the chat UI now fills in.
 *
 * A6 widens the surface to the rest of the CLI local set through the
 * same adapter: lsp, web_fetch, activate_skill (bound to the skills
 * the runtime discovered for the workspace) and, when a search
 * endpoint is configured, web_search. Connected MCP server tools
 * (mcp__*) and their resource tools join when the runtime hands in a
 * connected manager. AskUserQuestion, the plan tools and delegate_task
 * are host-registered by the runtime, not part of this list.
 */
export const DESKTOP_LOCAL_TOOL_NAMES = [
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
  // Project memory (A5): same store/tool as the CLI, bound to the
  // workspace; notes are recalled into the local system prompt tail.
  'project_memory',
  'lsp',
  'web_fetch',
  'activate_skill',
] as const;

/** Registered only when OCEAN_WEB_SEARCH_URL configures a search service. */
export const DESKTOP_OPTIONAL_TOOL_NAMES = ['web_search'] as const;

export type DesktopLocalToolName = typeof DESKTOP_LOCAL_TOOL_NAMES[number];

export interface DesktopSandboxStatus {
  /** Sandbox requested by settings or OCEAN_SANDBOX_ENABLED. */
  enabled: boolean;
  platform: SandboxPlatform;
  /** Shell commands will actually run inside the OS sandbox. */
  available: boolean;
  /** Why the sandbox is not wrapping shell commands, when it is not. */
  reason?: string;
  /** Non-fatal sandbox policy warnings for the UI (e.g. an explicit env
   * passthrough grant dropped by managed-only rules). Names only, never
   * values. Shown in-turn like Claude's sandbox-unavailable warning. */
  warnings?: string[];
}

/**
 * Pure sandbox status projection. Windows has no OS sandbox for shell
 * commands (the same stance as the reference desktop app), and that is
 * stated plainly instead of silently pretending. When settings
 * explicitly enable the sandbox on an unsupported platform the status
 * keeps enabled=true with available=false: execution then fails
 * closed in the shell tools, never downgrades to unsandboxed.
 */
export function resolveDesktopSandboxStatus(input: {
  enabled: boolean;
  platform: SandboxPlatformInfo;
  enabledPlatforms?: readonly SandboxPlatform[];
}): DesktopSandboxStatus {
  const { enabled, platform } = input;
  if (!enabled) {
    return {
      enabled,
      platform: platform.platform,
      available: false,
      reason: platform.platform === 'windows'
        ? 'Windows shell commands run without an OS sandbox; the permission chain still applies. Run Ocean inside WSL2 for a sandboxed shell, or set sandbox.failIfUnavailable to refuse unsandboxed shell.'
        : 'Sandbox is disabled in settings; shell commands run without an OS sandbox.',
    };
  }
  const unavailable = getSandboxUnavailableReason(platform, input.enabledPlatforms);
  if (unavailable) {
    return {
      enabled,
      platform: platform.platform,
      available: false,
      reason: `Sandbox is required but unavailable: ${unavailable}. Shell execution fails closed (refused, not downgraded).${platform.platform === 'windows' || platform.platform === 'wsl' ? ' Run Ocean inside WSL2 for a sandboxed shell.' : ''}`,
    };
  }
  return { enabled, platform: platform.platform, available: true };
}

/** Sandbox status for a bound workspace under the run's policy. */
export function desktopSandboxStatus(
  policy: PermissionPolicy,
  workspace: string,
  platform: SandboxPlatformInfo = getSandboxPlatform(),
): DesktopSandboxStatus {
  try {
    const sandbox = policy.getSandboxPolicy(workspace);
    const status = resolveDesktopSandboxStatus({
      enabled: sandbox.enabled,
      platform,
      enabledPlatforms: sandbox.enabledPlatforms,
    });
    return sandbox.warnings?.length
      ? { ...status, warnings: [...sandbox.warnings] }
      : status;
  } catch (error) {
    // Invalid settings deny shell execution in the tools themselves;
    // status reporting must not crash the run before that happens.
    return {
      enabled: false,
      platform: platform.platform,
      available: false,
      reason: error instanceof Error ? error.message : 'Sandbox policy unavailable.',
    };
  }
}

export interface DesktopLocalToolsInput {
  /** Absolute path of the bound workspace; becomes the tools' cwd. */
  workspace: string;
  sessionId: string;
  userId: string;
  policy: PermissionPolicy;
  signal?: AbortSignal;
  /** Skills discovered for the workspace; activate_skill binds to these. */
  skills?: LoadedSkill[];
  /** Connected MCP manager; its mcp__* tools join the surface. */
  mcpManager?: McpClientManager;
  /** Entry 7: session additional directories (mid-session folders). */
  additionalDirectories?: readonly string[];
}

/** The one ToolContext desktop local hosts share (tools, MCP child host). */
export function desktopToolContext(input: DesktopLocalToolsInput): ToolContext {
  const { workspace, sessionId, userId, policy, signal } = input;
  return {
    cwd: workspace,
    userId,
    sessionId,
    signal,
    commandAdditionalDirectories: input.additionalDirectories,
    getPermissionMode: () => policy.getSelectedMode(),
    getAutoPolicies: () => policy.getAutoPolicies(),
    getMemorySensitiveTopicsEnabled: () => policy.getMemorySensitiveTopicsEnabled(),
    getSandboxPolicy: cwd => policy.getSandboxPolicy(cwd),
  };
}

/**
 * Assemble the desktop local tool subset in the shape the Core
 * ephemeral runtime consumes (description/inputSchema/execute plus the
 * authorization gates createCliToolAuthorization reads).
 */
export async function createDesktopLocalTools(
  input: DesktopLocalToolsInput,
): Promise<Record<string, any>> {
  const all = await toAgentToolSet(
    desktopToolContext(input), input.mcpManager, input.skills ?? [],
  );
  const tools: Record<string, any> = {};
  for (const name of DESKTOP_LOCAL_TOOL_NAMES) {
    if (!all[name]) throw new Error(`Local tool ${name} is unavailable.`);
    tools[name] = all[name];
  }
  for (const name of DESKTOP_OPTIONAL_TOOL_NAMES) {
    if (all[name]) tools[name] = all[name];
  }
  // MCP server tools and resource tools carry their own permission
  // gates in the adapter; nothing else from the full CLI set leaks in.
  for (const [name, tool] of Object.entries(all)) {
    if (name.startsWith('mcp__') || name.startsWith('mcp_')) tools[name] = tool;
  }
  return tools;
}

export type DesktopLocalBranchResult =
  | { status: 'branch'; branch: string; verified: true }
  | { status: 'detached'; branch: null; verified: false }
  | { status: 'not-a-repository'; branch: null; verified: false; reason: string }
  | { status: 'unavailable'; branch: null; verified: false; reason: string };

type ExecFileLike = (
  file: string,
  args: readonly string[],
  options: { timeout: number; windowsHide: boolean },
  callback: (error: Error | null, stdout: string, stderr: string) => void,
) => void;

const defaultExecFile: ExecFileLike = (file, args, options, callback) => {
  execFile(file, [...args], { ...options, encoding: 'utf8' }, (error, stdout, stderr) => {
    callback(error, String(stdout), String(stderr));
  });
};

/**
 * Report the real branch of a local workspace so a binding can be
 * marked verified. Runs git without a shell; detached HEAD and
 * non-repository directories are explicit states, never a guessed
 * branch name.
 */
export async function queryDesktopLocalBranch(
  workspacePath: string,
  exec: ExecFileLike = defaultExecFile,
): Promise<DesktopLocalBranchResult> {
  if (typeof workspacePath !== 'string' || !path.isAbsolute(workspacePath)) {
    return {
      status: 'unavailable',
      branch: null,
      verified: false,
      reason: 'Workspace path must be absolute.',
    };
  }
  const info = await stat(workspacePath).catch(() => undefined);
  if (!info?.isDirectory()) {
    return {
      status: 'unavailable',
      branch: null,
      verified: false,
      reason: 'Workspace path does not exist or is not a directory.',
    };
  }
  return new Promise(resolve => {
    exec(
      'git',
      ['-C', workspacePath, 'rev-parse', '--abbrev-ref', 'HEAD'],
      { timeout: 5_000, windowsHide: true },
      (error, stdout, stderr) => {
        if (error) {
          const detail = `${stderr}\n${error.message}`;
          if (/not a git repository/i.test(detail)) {
            resolve({
              status: 'not-a-repository',
              branch: null,
              verified: false,
              reason: 'Workspace is not a git repository.',
            });
          } else {
            resolve({
              status: 'unavailable',
              branch: null,
              verified: false,
              reason: 'Could not read the workspace branch.',
            });
          }
          return;
        }
        const branch = stdout.trim();
        if (!branch || branch === 'HEAD') {
          resolve({ status: 'detached', branch: null, verified: false });
          return;
        }
        resolve({ status: 'branch', branch, verified: true });
      },
    );
  });
}
