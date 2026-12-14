import type { ToolPermissionContext } from './migrationPermissionTypes.js'
import type { AutoPolicies, PermissionMode } from '../../permission-policy.js'
import { splitCommand_DEPRECATED } from './commands.js'
import type { PermissionResult } from './migrationPermissionTypes.js'

const AUTO_EDIT_ALLOWED_COMMANDS = [
  'mkdir',
  'touch',
  'rm',
  'rmdir',
  'mv',
  'cp',
  'sed',
] as const

type FilesystemCommand = (typeof AUTO_EDIT_ALLOWED_COMMANDS)[number]

function isFilesystemCommand(command: string): command is FilesystemCommand {
  return AUTO_EDIT_ALLOWED_COMMANDS.includes(command as FilesystemCommand)
}

function validateCommandForMode(
  cmd: string,
  toolPermissionContext: ToolPermissionContext,
): PermissionResult {
  const trimmedCmd = cmd.trim()
  const [baseCmd] = trimmedCmd.split(/\s+/)

  if (!baseCmd) {
    return {
      behavior: 'passthrough',
      message: 'Base command not found',
    }
  }

  // Under the Auto accept-edits policy, auto-allow filesystem operations
  if (
    toolPermissionContext.mode === 'auto' &&
    toolPermissionContext.autoPolicies?.acceptEdits &&
    isFilesystemCommand(baseCmd)
  ) {
    return {
      behavior: 'allow',
      updatedInput: { command: cmd },
      decisionReason: {
        type: 'autoPolicy',
        policy: 'acceptEdits',
      },
    }
  }

  return {
    behavior: 'passthrough',
    message: `No auto-policy handling for '${baseCmd}' in ${toolPermissionContext.mode} mode`,
  }
}

/**
 * Checks if commands should be handled differently based on the current
 * permission mode and Auto policies.
 *
 * This is the main entry point for auto-policy permission logic.
 * Currently handles the Auto accept-edits policy for filesystem commands.
 *
 * @param input - The bash command input
 * @param toolPermissionContext - Context containing mode and permissions
 * @returns
 * - 'allow' if the current mode permits auto-approval
 * - 'ask' if the command needs approval in current mode
 * - 'passthrough' if no mode-specific handling applies
 */
export function checkPermissionMode(
  input: { command: string },
  toolPermissionContext: ToolPermissionContext,
): PermissionResult {
  // Skip under the Auto bypass policy (handled elsewhere)
  if (toolPermissionContext.mode === 'auto' && toolPermissionContext.autoPolicies?.bypass) {
    return {
      behavior: 'passthrough',
      message: 'Auto bypass policy is handled in main permission flow',
    }
  }

  // Skip under the Auto non-interactive policy (handled in main permission flow)
  if (toolPermissionContext.mode === 'auto' && toolPermissionContext.autoPolicies?.dontAsk) {
    return {
      behavior: 'passthrough',
      message: 'Auto non-interactive policy is handled in main permission flow',
    }
  }

  const commands = splitCommand_DEPRECATED(input.command)

  // Check each subcommand
  for (const cmd of commands) {
    const result = validateCommandForMode(cmd, toolPermissionContext)

    // If any command triggers auto-policy behavior, return that result
    if (result.behavior !== 'passthrough') {
      return result
    }
  }

  // No auto-policy handling needed
  return {
    behavior: 'passthrough',
    message: 'No auto-policy validation required',
  }
}

export function getAutoAllowedCommands(
  policy: { mode: PermissionMode; autoPolicies?: AutoPolicies },
): readonly string[] {
  return policy.mode === 'auto' && policy.autoPolicies?.acceptEdits
    ? AUTO_EDIT_ALLOWED_COMMANDS : []
}

// Ocean compatibility: retain existing proven auto-policy and transfer evidence.
export function referenceBashModeCandidate(
  policy: { mode: PermissionMode; autoPolicies?: AutoPolicies }, argv: readonly string[],
): boolean {
  return getAutoAllowedCommands(policy).includes(argv[0] ?? '');
}

/** Adapt the Auto accept-edits policy to a proven literal nonrecursive
 * create subset. Other reference candidates still require full
 * mutation-path validation; the policy must never bypass an explicit
 * Ask or Deny. */
export function referenceBashCreatePaths(
  policy: { mode: PermissionMode; autoPolicies?: AutoPolicies }, argv: readonly string[],
): string[] | undefined {
  if (!referenceBashModeCandidate(policy,argv)) return;
  const [exe,...args] = argv;
  if (exe !== 'mkdir' && exe !== 'touch') return;
  const paths: string[] = [];
  let options = true;
  for (const arg of args) {
    if (options && arg === '--') { options = false; continue; }
    if (options && arg.startsWith('-')) {
      if (exe === 'mkdir' && arg === '-p') continue;
      return;
    }
    if (!arg || arg.startsWith('-') || arg.startsWith('/') || arg.includes('~') || /[\x00-\x1f\x7f\\:*?[\]{}$]/.test(arg) ||
        arg.split('/').some(part => part === '..')) return;
    paths.push(arg);
  }
  return paths.length ? paths : undefined;
}


export interface BashTransferEvidence {
  kind:'cp'|'mv';
  sources:string[];
  destination:string;
}

/** A portable, literal cp/mv operand subset. This is restriction evidence,
 * not permission to copy, rename, overwrite or recursively traverse.
 * Flags that alter target interpretation (including -t/-T) need their
 * own validation and never inherit this evidence as an Allow. */
export function referenceBashTransferOperands(argv:readonly string[]):BashTransferEvidence|undefined {
  const kind=argv[0];
  if(kind!=='cp'&&kind!=='mv')return;
  const args=argv.slice(argv[1]==='--'?2:1);
  if(args.length<2||args.some(arg=>!arg||arg.startsWith('-')||
    /[\x00-\x1f\x7f\\*?\[\]{}$~]/.test(arg)))return;
  return {kind,sources:args.slice(0,-1),destination:args[args.length-1]};
}
