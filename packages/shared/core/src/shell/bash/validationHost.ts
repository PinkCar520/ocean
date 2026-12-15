import { homedir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { statSync } from 'node:fs';
import { containsVulnerableUncPath } from '../readOnlyValidation.js';
import { stripSafeWrappers } from './restrictionCandidates.js';
import { tryParseShellCommand } from './shellQuote.js';
import type { ReferenceDecisionReason, ToolPermissionContext } from './migrationPermissionTypes.js';
import type { FilesystemPermissionContext } from '../../permissions/filesystem.js';

export type FileOperationType='read'|'write'|'create';
export interface ReferenceReadOnlyHost {
  cwd:string;
  originalCwd:string;
  bareGitRepository:boolean;
  sandboxEnabled:boolean;
}
export interface ReferencePathPermissionContext extends ToolPermissionContext, FilesystemPermissionContext {
  validatePath(path:string,cwd:string,operation:FileOperationType):Promise<{allowed:boolean;resolvedPath:string;decisionReason?:ReferenceDecisionReason}>;
}
export function getPlatform(){return process.platform==='win32'?'windows':process.platform==='linux'&&!!process.env.WSL_DISTRO_NAME?'wsl':process.platform;}
export function isReferenceInternalBuild():boolean{return false;}
const MAX_DIRS_TO_LIST = 5
export function formatDirectoryList(directories: string[]): string {
  const dirCount = directories.length

  if (dirCount <= MAX_DIRS_TO_LIST) {
    return directories.map(dir => `'${dir}'`).join(', ')
  }

  const firstDirs = directories
    .slice(0, MAX_DIRS_TO_LIST)
    .map(dir => `'${dir}'`)
    .join(', ')

  return `${firstDirs}, and ${dirCount - MAX_DIRS_TO_LIST} more`
}


export function expandTilde(path: string): string {
  if (
    path === '~' ||
    path.startsWith('~/') ||
    (process.platform === 'win32' && path.startsWith('~\\'))
  ) {
    return homedir() + path.slice(1)
  }
  return path
}


const WINDOWS_DRIVE_ROOT_REGEX = /^[A-Za-z]:\/?$/;
const WINDOWS_DRIVE_CHILD_REGEX = /^[A-Za-z]:\/[^/]+$/;
export function isDangerousRemovalPath(resolvedPath: string): boolean {
  // Callers pass both slash forms; collapse runs so C:\\Windows (valid in
  // PowerShell) doesn't bypass the drive-child check.
  const forwardSlashed = resolvedPath.replace(/[\\/]+/g, '/')

  if (forwardSlashed === '*' || forwardSlashed.endsWith('/*')) {
    return true
  }

  const normalizedPath =
    forwardSlashed === '/' ? forwardSlashed : forwardSlashed.replace(/\/$/, '')

  if (normalizedPath === '/') {
    return true
  }

  if (WINDOWS_DRIVE_ROOT_REGEX.test(normalizedPath)) {
    return true
  }

  const normalizedHome = homedir().replace(/[\\/]+/g, '/')
  if (normalizedPath === normalizedHome) {
    return true
  }

  // Direct children of root: /usr, /tmp, /etc (but not /usr/local)
  const parentDir = dirname(normalizedPath)
  if (parentDir === '/') {
    return true
  }

  if (WINDOWS_DRIVE_CHILD_REGEX.test(normalizedPath)) {
    return true
  }

  return false
}


export function isNormalizedGitCommand(command: string): boolean {
  // Fast path: catch the most common case before any parsing
  if (command.startsWith('git ') || command === 'git') {
    return true
  }
  const stripped = stripSafeWrappers(command)
  const parsed = tryParseShellCommand(stripped)
  if (parsed.success && parsed.tokens.length > 0) {
    // Direct git command
    if (parsed.tokens[0] === 'git') {
      return true
    }
    // "xargs git ..." — xargs runs git in the current directory,
    // so it must be treated as a git command for cd+git security checks.
    // This matches the xargs prefix handling in filterRulesByContentsMatchingInput.
    if (parsed.tokens[0] === 'xargs' && parsed.tokens.includes('git')) {
      return true
    }
    return false
  }
  return /^git(?:\s|$)/.test(stripped)
}


export function getDirectoryForPath(value:string):string {
  if(containsVulnerableUncPath(value))return dirname(value);
  const absolute=resolve(expandTilde(value));
  try{if(statSync(absolute).isDirectory())return absolute;}catch{/* suggestion only */}
  return dirname(absolute);
}
/** Bind to the actual host filesystem permission evaluator. No default allow,
 * lexical-only proof, or automatic access outside the host working roots. */
export async function validatePath(value:string,cwd:string,context:ReferencePathPermissionContext,operation:FileOperationType){
  if(containsVulnerableUncPath(value)||value.includes('\0'))return {
    allowed:false,resolvedPath:value,decisionReason:{type:'other' as const,reason:'Unsafe path requires explicit review'}
  };
  return context.validatePath(value,cwd,operation);
}
