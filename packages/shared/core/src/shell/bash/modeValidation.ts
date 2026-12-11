import type { ToolPermissionContext } from './migrationPermissionTypes.js'
import { splitCommand_DEPRECATED } from './commands.js'
import type { PermissionResult } from './migrationPermissionTypes.js'

const ACCEPT_EDITS_ALLOWED_COMMANDS = [
  'mkdir',
  'touch',
  'rm',
  'rmdir',
  'mv',
  'cp',
  'sed',
] as const

type FilesystemCommand = (typeof ACCEPT_EDITS_ALLOWED_COMMANDS)[number]

function isFilesystemCommand(command: string): command is FilesystemCommand {
  return ACCEPT_EDITS_ALLOWED_COMMANDS.includes(command as FilesystemCommand)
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

  // In Accept Edits mode, auto-allow filesystem operations
  if (
    toolPermissionContext.mode === 'acceptEdits' &&
    isFilesystemCommand(baseCmd)
  ) {
    return {
      behavior: 'allow',
      updatedInput: { command: cmd },
      decisionReason: {
        type: 'mode',
        mode: 'acceptEdits',
      },
    }
  }

  return {
    behavior: 'passthrough',
    message: `No mode-specific handling for '${baseCmd}' in ${toolPermissionContext.mode} mode`,
  }
}

/**
 * Checks if commands should be handled differently based on the current permission mode
 *
 * This is the main entry point for mode-based permission logic.
 * Currently handles Accept Edits mode for filesystem commands,
 * but designed to be extended for other modes.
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
  // Skip if in bypass mode (handled elsewhere)
  if (toolPermissionContext.mode === 'bypassPermissions') {
    return {
      behavior: 'passthrough',
      message: 'Bypass mode is handled in main permission flow',
    }
  }

  // Skip if in dontAsk mode (handled in main permission flow)
  if (toolPermissionContext.mode === 'dontAsk') {
    return {
      behavior: 'passthrough',
      message: 'DontAsk mode is handled in main permission flow',
    }
  }

  const commands = splitCommand_DEPRECATED(input.command)

  // Check each subcommand
  for (const cmd of commands) {
    const result = validateCommandForMode(cmd, toolPermissionContext)

    // If any command triggers mode-specific behavior, return that result
    if (result.behavior !== 'passthrough') {
      return result
    }
  }

  // No mode-specific handling needed
  return {
    behavior: 'passthrough',
    message: 'No mode-specific validation required',
  }
}

export function getAutoAllowedCommands(
  mode: ToolPermissionContext['mode'],
): readonly string[] {
  return mode === 'acceptEdits' ? ACCEPT_EDITS_ALLOWED_COMMANDS : []
}

// Ocean compatibility: retain existing proven mode and transfer evidence.
export function referenceBashModeCandidate(mode: string, argv: readonly string[]): boolean {
  return getAutoAllowedCommands(mode).includes(argv[0] ?? '');
}

/** Adapt acceptEdits to a proven literal nonrecursive create subset.
 * Other reference mode candidates still require full mutation-path
 * validation; the mode must never bypass an explicit Ask or Deny. */
export function referenceBashCreatePaths(mode: string, argv: readonly string[]): string[] | undefined {
  if (!referenceBashModeCandidate(mode,argv)) return;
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
