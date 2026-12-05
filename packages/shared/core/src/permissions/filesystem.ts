/** Reference filesystem permission safety helpers, transferred from
 * restored-src/src/utils/permissions/filesystem.ts. The Host supplies roots,
 * resolved path evidence and live rules; these helpers do not grant access.
 */
import { homedir } from 'node:os';
import * as path from 'node:path';
import { join, posix, sep, resolve } from 'node:path';
import ignore from 'ignore';
import type { PermissionRuleOrigin } from '../permission-policy.js';
import { containsVulnerableUncPath } from '../shell/readOnlyValidation.js';

export interface FilesystemPermissionContext {
  workspace: string;
  settingsPaths?: readonly string[];
  additionalWorkingDirectories?: ReadonlyMap<string, unknown>;
}
const expandPath = (p: string) => resolve(p.startsWith('~/') || p.startsWith('~\\') ? join(homedir(), p.slice(2)) : p === '~' ? homedir() : p);
const getPlatform = () => process.platform === 'win32' ? 'windows' : process.platform === 'linux' && !!process.env.WSL_DISTRO_NAME ? 'wsl' : process.platform;
const containsPathTraversal = (p: string) => p.split(/[\\/]/).includes('..');
function relativePath(from: string, to: string): string { return path.relative(from, to).split(sep).join('/'); }

export const DANGEROUS_FILES = [
  '.gitconfig',
  '.gitmodules',
  '.bashrc',
  '.bash_profile',
  '.zshrc',
  '.zprofile',
  '.profile',
  '.ripgreprc',
  '.mcp.json',
  '.claude.json',
] as const

/**
 * Dangerous directories that should be protected from auto-editing.
 * These directories contain sensitive configuration or executable files.
 */
export const DANGEROUS_DIRECTORIES = [
  '.git',
  '.vscode',
  '.idea',
  '.claude',
  // Ocean's own project control directory has the same trust boundary.
  '.ocean',
] as const

/**
 * Normalizes a path for case-insensitive comparison.
 * This prevents bypassing security checks using mixed-case paths on case-insensitive
 * filesystems (macOS/Windows) like `.cLauDe/Settings.locaL.json`.
 *
 * We always normalize to lowercase regardless of platform for consistent security.
 * @param path The path to normalize
 * @returns The lowercase path for safe comparison
 */
export function normalizeCaseForComparison(path: string): string {
  return path.toLowerCase()
}

export function isClaudeSettingsPath(filePath: string, context: FilesystemPermissionContext): boolean {
  // SECURITY: Normalize path structure first to prevent bypass via redundant ./
  // sequences like `./.claude/./settings.json` which would evade the endsWith() check
  const expandedPath = expandPath(filePath)

  // Normalize for case-insensitive comparison to prevent bypassing security
  // with paths like .cLauDe/Settings.locaL.json
  const normalizedPath = normalizeCaseForComparison(expandedPath)

  // Use platform separator so endsWith checks work on both Unix (/) and Windows (\)
  if (
    normalizedPath.endsWith(`${sep}.claude${sep}settings.json`) ||
    normalizedPath.endsWith(`${sep}.claude${sep}settings.local.json`)
  ) {
    // Include .claude/settings.json even for other projects
    return true
  }
  // Check for current project's settings files (including managed settings and CLI args)
  // Both paths are now absolute and normalized for consistent comparison
  return (context.settingsPaths ?? []).some(
    settingsPath => normalizeCaseForComparison(expandPath(settingsPath)) === normalizedPath,
  )
}

// Always ask when Claude Code tries to edit its own config files
function isClaudeConfigFilePath(filePath: string, context: FilesystemPermissionContext): boolean {
  if (isClaudeSettingsPath(filePath, context)) {
    return true
  }

  // Check if file is within .claude/commands or .claude/agents directories
  // using proper path segment validation (not string matching with includes())
  // pathInWorkingPath now handles case-insensitive comparison to prevent bypasses
  const commandsDir = join(context.workspace, '.claude', 'commands')
  const agentsDir = join(context.workspace, '.claude', 'agents')
  const skillsDir = join(context.workspace, '.claude', 'skills')

  return (
    pathInWorkingPath(filePath, commandsDir) ||
    pathInWorkingPath(filePath, agentsDir) ||
    pathInWorkingPath(filePath, skillsDir)
  )
}

function isDangerousFilePathToAutoEdit(path: string): boolean {
  const absolutePath = expandPath(path)
  const pathSegments = absolutePath.split(sep)
  const fileName = pathSegments.at(-1)

  // Check for UNC paths (defense-in-depth to catch any patterns that might not be caught by containsVulnerableUncPath)
  // Block anything starting with \\ or // as these are potentially UNC paths that could access network resources
  if (path.startsWith('\\\\') || path.startsWith('//')) {
    return true
  }

  // Check if path is within dangerous directories (case-insensitive to prevent bypasses)
  for (let i = 0; i < pathSegments.length; i++) {
    const segment = pathSegments[i]!
    const normalizedSegment = normalizeCaseForComparison(segment)

    for (const dir of DANGEROUS_DIRECTORIES) {
      if (normalizedSegment !== normalizeCaseForComparison(dir)) {
        continue
      }

      // Special case: .claude/worktrees/ is a structural path (where Claude stores
      // git worktrees), not a user-created dangerous directory. Skip the .claude
      // segment when it's followed by 'worktrees'. Any nested .claude directories
      // within the worktree (not followed by 'worktrees') are still blocked.
      if (dir === '.claude') {
        const nextSegment = pathSegments[i + 1]
        if (
          nextSegment &&
          normalizeCaseForComparison(nextSegment) === 'worktrees'
        ) {
          break // Skip this .claude, continue checking other segments
        }
      }

      return true
    }
  }

  // Check for dangerous configuration files (case-insensitive)
  if (fileName) {
    const normalizedFileName = normalizeCaseForComparison(fileName)
    if (
      (DANGEROUS_FILES as readonly string[]).some(
        dangerousFile =>
          normalizeCaseForComparison(dangerousFile) === normalizedFileName,
      )
    ) {
      return true
    }
  }

  return false
}

export function hasSuspiciousWindowsPathPattern(path: string): boolean {
  // Check for NTFS Alternate Data Streams
  // Look for ':' after position 2 to skip drive letters (e.g., C:\)
  // Examples: file.txt::$DATA, .bashrc:hidden, settings.json:stream
  // Note: ADS colon syntax is only interpreted by the Windows kernel. On WSL,
  // DrvFs mounts route file operations through the Windows kernel, so colon
  // syntax is still interpreted as ADS separators. On Linux/macOS (non-WSL),
  // even when NTFS is mounted, ADS is accessed via xattrs (ntfs-3g) not colon
  // syntax, and colons are valid filename characters.
  if (getPlatform() === 'windows' || getPlatform() === 'wsl') {
    const colonIndex = path.indexOf(':', 2)
    if (colonIndex !== -1) {
      return true
    }
  }

  // Check for 8.3 short names
  // Look for '~' followed by a digit
  // Examples: GIT~1, CLAUDE~1, SETTIN~1.JSON, BASHRC~1
  if (/~\d/.test(path)) {
    return true
  }

  // Check for long path prefixes (both backslash and forward slash variants)
  // Examples: \\?\C:\Users\..., \\.\C:\..., //?/C:/..., //./C:/...
  if (
    path.startsWith('\\\\?\\') ||
    path.startsWith('\\\\.\\') ||
    path.startsWith('//?/') ||
    path.startsWith('//./')
  ) {
    return true
  }

  // Check for trailing dots and spaces that Windows strips during path resolution
  // Examples: .git., .claude , .bashrc..., settings.json.
  // This can bypass string matching if ".git" is blocked but ".git." is used
  if (/[.\s]+$/.test(path)) {
    return true
  }

  // Check for DOS device names that Windows treats as special devices
  // Examples: .git.CON, settings.json.PRN, .bashrc.AUX
  // Device names: CON, PRN, AUX, NUL, COM1-9, LPT1-9
  if (/\.(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i.test(path)) {
    return true
  }

  // Check for three or more consecutive dots (...) when used as a path component
  // This pattern can be used to bypass security checks or create confusion
  // Examples: .../file.txt, path/.../file
  // Only block when dots are preceded AND followed by path separators (/ or \)
  // This allows legitimate uses like Next.js catch-all routes [...]name]
  if (/(^|\/|\\)\.{3,}(\/|\\|$)/.test(path)) {
    return true
  }

  // Check for UNC paths (on all platforms for defense-in-depth)
  // Examples: \\server\share, \\foo.com\file, //server/share, \\192.168.1.1\share
  // UNC paths can access remote resources, leak credentials, and bypass working directory restrictions
  if (containsVulnerableUncPath(path)) {
    return true
  }

  return false
}

export function checkPathSafetyForAutoEdit(
  path: string,
  precomputedPathsToCheck: readonly string[],
  context: FilesystemPermissionContext,
):
  | { safe: true }
  | { safe: false; message: string; classifierApprovable: boolean } {
  // Get all paths to check (original + symlink resolved paths)
  const pathsToCheck =
    [path, ...precomputedPathsToCheck]

  // Check for suspicious Windows path patterns on all paths
  for (const pathToCheck of pathsToCheck) {
    if (hasSuspiciousWindowsPathPattern(pathToCheck)) {
      return {
        safe: false,
        message: `Ocean requested permissions to write to ${path}, which contains a suspicious Windows path pattern that requires manual approval.`,
        classifierApprovable: false,
      }
    }
  }

  // Check for Claude config files on all paths
  for (const pathToCheck of pathsToCheck) {
    if (isClaudeConfigFilePath(pathToCheck, context)) {
      return {
        safe: false,
        message: `Ocean requested permissions to write to ${path}, but you haven't granted it yet.`,
        classifierApprovable: true,
      }
    }
  }

  // Check for dangerous files on all paths
  for (const pathToCheck of pathsToCheck) {
    if (isDangerousFilePathToAutoEdit(pathToCheck)) {
      return {
        safe: false,
        message: `Ocean requested permissions to edit ${path} which is a sensitive file.`,
        classifierApprovable: true,
      }
    }
  }

  // All safety checks passed
  return { safe: true }
}

/** Reference directory collection; additional roots must come from trusted
 * Host session state, not from tool input. */
export function allWorkingDirectories(context: FilesystemPermissionContext): Set<string> {
  return new Set([context.workspace, ...(context.additionalWorkingDirectories?.keys() ?? [])]);
}

export function pathInWorkingPath(path: string, workingPath: string): boolean {
  const absolutePath = expandPath(path)
  const absoluteWorkingPath = expandPath(workingPath)

  // On macOS, handle common symlink issues:
  // - /var -> /private/var
  // - /tmp -> /private/tmp
  const normalizedPath = absolutePath
    .replace(/^\/private\/var\//, '/var/')
    .replace(/^\/private\/tmp(\/|$)/, '/tmp$1')
  const normalizedWorkingPath = absoluteWorkingPath
    .replace(/^\/private\/var\//, '/var/')
    .replace(/^\/private\/tmp(\/|$)/, '/tmp$1')

  // Normalize case for case-insensitive comparison to prevent bypassing security
  // checks on case-insensitive filesystems (macOS/Windows) like .cLauDe/CoMmAnDs
  const caseNormalizedPath = getPlatform() === 'windows' ? normalizeCaseForComparison(normalizedPath) : normalizedPath
  const caseNormalizedWorkingPath = getPlatform() === 'windows' ? normalizeCaseForComparison(normalizedWorkingPath) : normalizedWorkingPath

  // Use cross-platform relative path helper
  const relative = relativePath(caseNormalizedWorkingPath, caseNormalizedPath)

  // Same path
  if (relative === '') {
    return true
  }

  if (containsPathTraversal(relative)) {
    return false
  }

  // Path is inside (relative path that doesn't go up)
  return !posix.isAbsolute(relative) && !path.isAbsolute(relative)
}

/** Reference every-path/some-root membership check. No implicit filesystem
 * probing or memoized symlink data; callers supply freshly resolved forms.
 */
export function pathInAllowedWorkingPath(pathsToCheck: readonly string[], workingPaths: readonly string[]): boolean {
  return pathsToCheck.length > 0 && workingPaths.length > 0 && pathsToCheck.every(pathToCheck =>
    workingPaths.some(workingPath => pathInWorkingPath(pathToCheck, workingPath)));
}

// Existing Ocean per-rule ignore matcher, moved rather than duplicated.
// Origin semantics remain unchanged for existing permission settings.
export function matchesFileRule(pattern: string, candidate: string, origin?: PermissionRuleOrigin): boolean {
  const workspace = origin?.workspaceRoot ?? process.cwd();
  const home = origin?.homeRoot ?? homedir();
  const target = candidate.startsWith('~/')
    ? path.resolve(home, candidate.slice(2))
    : path.resolve(workspace, candidate);
  let root = workspace;
  if (pattern.startsWith('//')) {
    root = path.parse(target).root;
    pattern = pattern.slice(1);
    if (process.platform === 'win32' && /^\/[a-z]\//i.test(pattern)) {
      if (root[0].toLowerCase() !== pattern[1].toLowerCase()) return false;
      pattern = pattern.slice(2);
    }
  } else if (pattern.startsWith('~/')) {
    root = home;
    pattern = pattern.slice(1);
  } else if (pattern.startsWith('/')) {
    root = origin?.settingsRoot ?? workspace;
  } else if (pattern.startsWith('./')) {
    pattern = pattern.slice(2);
  }
  const local = path.relative(root, target);
  if (!local || local === '..' || local.startsWith(`..${path.sep}`) || path.isAbsolute(local)) return false;
  if (pattern.endsWith('/**')) pattern = pattern.slice(0, -3);
  return ignore().add(pattern).ignores(local.split(path.sep).join('/'));
}
