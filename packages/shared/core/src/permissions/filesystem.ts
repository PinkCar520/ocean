/** Reference filesystem permission safety helpers, transferred from
 * restored-src/src/utils/permissions/filesystem.ts. The Host supplies roots,
 * resolved path evidence and live rules; these helpers do not grant access.
 */
import { homedir } from 'node:os';
import * as path from 'node:path';
import { join, posix, sep, resolve } from 'node:path';
import ignore from 'ignore';
import type { AutoPolicies, PermissionMode, PermissionNotice, PermissionRuleOrigin } from '../permission-policy.js';
import { containsVulnerableUncPath } from '../shell/readOnlyValidation.js';
import {
  isExemptLaunchTarget, isProtectedWriteTarget,
} from '../filesystem/protected-paths.js';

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
  // Linear scan from the end: a trailing run of dots/whitespace exists
  // exactly when the final character is a dot or whitespace.
  const lastChar = path[path.length - 1]
  if (lastChar === '.' || (lastChar !== undefined && /\s/.test(lastChar))) {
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

  // Check for dangerous files on all paths. The one exempt target —
  // a working root's own `.ocean/launch.json` (docs/specs/permissions-and-approval.md) — is an
  // ordinary editable file for permission purposes; every other
  // protected segment stays unsafe here and hard-denies in the write
  // permission check below.
  const roots = [context.workspace,
    ...(context.additionalWorkingDirectories?.keys() ?? [])];
  for (const pathToCheck of pathsToCheck) {
    if (isExemptLaunchTarget(pathToCheck, roots)) continue;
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

export function pathInWorkingPath(candidate: string, workingPath: string): boolean {
  const absolutePath = expandPath(candidate)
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

/** Resolve the reference permission grammar against trusted Host roots.
 * Unanchored rules are relative to the workspace; rooted rules retain their
 * settings origin. On Windows an explicit POSIX-style drive is checked.
 */
export function patternWithRoot(pattern: string, origin: PermissionRuleOrigin | undefined, target: string): { relativePattern: string; root: string | null } {
  const workspace = origin?.workspaceRoot ?? process.cwd();
  if (pattern.startsWith('//')) {
    const relativePattern = pattern.slice(1);
    if (process.platform === 'win32' && /^\/[a-z]\//i.test(relativePattern)) {
      return { relativePattern: relativePattern.slice(2), root: relativePattern[1].toUpperCase() + ':\\' };
    }
    return { relativePattern, root: path.parse(target).root };
  }
  if (pattern.startsWith('~/')) {
    return { relativePattern: pattern.slice(1), root: origin?.homeRoot ?? homedir() };
  }
  if (pattern.startsWith('/')) {
    return { relativePattern: pattern, root: origin?.settingsRoot ?? workspace };
  }
  return { relativePattern: pattern.startsWith('./') ? pattern.slice(2) : pattern, root: null };
}

interface FilePatternRule {
  pattern: string;
  origin?: PermissionRuleOrigin;
}

/** Reference root grouping, retaining every original rule and its identity.
 * Do not collapse duplicate patterns from different permission sources.
 */
export function getPatternsByRoot<T extends FilePatternRule>(rules: readonly T[], target: string): Map<string, Map<string, T[]>> {
  const patternsByRoot = new Map<string, Map<string, T[]>>();
  for (const rule of rules) {
    const { relativePattern, root } = patternWithRoot(rule.pattern, rule.origin, target);
    const effectiveRoot = root ?? rule.origin?.workspaceRoot ?? process.cwd();
    let patternsForRoot = patternsByRoot.get(effectiveRoot);
    if (!patternsForRoot) {
      patternsForRoot = new Map();
      patternsByRoot.set(effectiveRoot, patternsForRoot);
    }
    const matches = patternsForRoot.get(relativePattern) ?? [];
    matches.push(rule);
    patternsForRoot.set(relativePattern, matches);
  }
  return patternsByRoot;
}

/** Match a path against the supplied same-behavior rules. Ocean evaluates
 * deny/ask independently: gitignore negation in one rule must not erase
 * another explicit deny. Keep rule ordering and identity for audit evidence.
 */
export function matchingRuleForInput<T extends FilePatternRule>(candidate: string, rules: readonly T[]): T | null {
  const matched = new Set<T>();
  // Relative input paths must be resolved per origin, not once using an
  // unrelated process cwd or settings directory.
  const rulesByTarget = new Map<string, T[]>();
  for (const rule of rules) {
    const workspace = rule.origin?.workspaceRoot ?? process.cwd();
    const home = rule.origin?.homeRoot ?? homedir();
    const target = candidate.startsWith('~/')
      ? path.resolve(home, candidate.slice(2))
      : path.resolve(workspace, candidate);
    const group = rulesByTarget.get(target) ?? [];
    group.push(rule);
    rulesByTarget.set(target, group);
  }
  for (const [target, targetRules] of rulesByTarget) {
    for (const [root, patternMap] of getPatternsByRoot(targetRules, target)) {
      const local = path.relative(root, target);
      if (!local || local === '..' || local.startsWith('..' + path.sep) || path.isAbsolute(local)) continue;
      const relativePathStr = local.split(path.sep).join('/');
      for (const [pattern, originalRules] of patternMap) {
        const adjustedPattern = pattern.endsWith('/**') ? pattern.slice(0, -3) : pattern;
        if (ignore().add(adjustedPattern).ignores(relativePathStr)) {
          for (const rule of originalRules) matched.add(rule);
        }
      }
    }
  }
  return rules.find(rule => matched.has(rule)) ?? null;
}

// Keep the existing production policy entry point as a narrow adapter.
export function matchesFileRule(pattern: string, candidate: string, origin?: PermissionRuleOrigin): boolean {
  return matchingRuleForInput(candidate, [{ pattern, origin }]) !== null;
}

/** Reference projection of rooted ignore patterns onto a search root.
 * Projection is a search optimization, not an authorization decision:
 * the original rule and all resolved path forms remain authoritative.
 */
function prependDirSep(pattern: string): string {
  return posix.join('/', pattern);
}

function normalizePatternToPath({ patternRoot, pattern, rootPath }: {
  patternRoot: string;
  pattern: string;
  rootPath: string;
}): string | null {
  const fullPattern = posix.join(patternRoot, pattern);
  if (patternRoot === rootPath) {
    return prependDirSep(pattern);
  } else if (fullPattern.startsWith(rootPath.endsWith('/') ? rootPath : rootPath + '/')) {
    return prependDirSep(fullPattern.slice(rootPath.length));
  } else {
    const relative = posix.relative(rootPath, patternRoot);
    if (!relative || relative.startsWith('../') || relative === '..' || posix.isAbsolute(relative)) return null;
    return prependDirSep(posix.join(relative, pattern));
  }
}

export function normalizePatternsToPath(patternsByRoot: ReadonlyMap<string | null, readonly string[]>, root: string): string[] {
  const toPosix = (value: string) => path.resolve(value).split(sep).join('/');
  const rootPath = toPosix(root);
  const result = new Set((patternsByRoot.get(null) ?? []).filter(pattern => !pattern.startsWith('!')));
  for (const [patternRoot, patterns] of patternsByRoot) {
    if (patternRoot === null) continue;
    // Different Windows drives have no meaningful relative pattern.
    if (path.parse(path.resolve(patternRoot)).root.toLowerCase() !== path.parse(path.resolve(root)).root.toLowerCase()) continue;
    for (const pattern of patterns) {
      // Negations must never cancel an independent explicit deny.
      if (pattern.startsWith('!')) continue;
      const normalizedPattern = normalizePatternToPath({ patternRoot: toPosix(patternRoot), pattern, rootPath });
      if (normalizedPattern) result.add(normalizedPattern);
    }
  }
  return [...result];
}

/** Collect already selected Read deny path rules without dropping their roots. */
export function getFileReadIgnorePatterns(rules: readonly FilePatternRule[], target: string): Map<string | null, string[]> {
  const patternsByRoot = getPatternsByRoot(rules, target);
  const result = new Map<string | null, string[]>();
  for (const [root, patternMap] of patternsByRoot) {
    result.set(root, [...patternMap.keys()].filter(pattern => !pattern.startsWith('!')));
  }
  return result;
}

/** Host-owned internal resource binding. This is not a model-supplied path
 * allowlist. A structured tool may access only its specific resource, never
 * the surrounding session store, journal, settings or memory directory.
 */
export interface InternalPathResource {
  kind: 'plan' | 'projectMemory' | 'scratchpad' | 'toolResult' | 'sessionMemory' | 'agentMemory' | 'bundledSkill';
  path: string;
  scope: 'file' | 'directory';
  readable: boolean;
  editable: boolean;
}

type InternalPathDecision =
  | { behavior: 'allow'; reason: string }
  | { behavior: 'passthrough'; message: '' };

function checkInternalPath(pathsToCheck: readonly string[], resources: readonly InternalPathResource[], access: 'readable' | 'editable'): InternalPathDecision {
  // Require fresh Host-resolved evidence for both the lexical and resolved
  // path; every form must belong to the same resource, not a union of roots.
  if (pathsToCheck.length < 2 || pathsToCheck.some(candidate =>
    !path.isAbsolute(candidate) || hasSuspiciousWindowsPathPattern(candidate))) {
    return { behavior: 'passthrough', message: '' };
  }
  for (const resource of resources) {
    if (!resource[access] || !path.isAbsolute(resource.path) || hasSuspiciousWindowsPathPattern(resource.path)) continue;
    if (pathsToCheck.every(candidate => {
      const local = path.relative(resource.path, candidate);
      return local === '' || (resource.scope === 'directory' && local !== '..' &&
        !local.startsWith('..' + sep) && !path.isAbsolute(local));
    })) return { behavior: 'allow', reason: 'Host-bound internal ' + resource.kind + ' resource permits ' + access };
  }
  return { behavior: 'passthrough', message: '' };
}

export function checkEditableInternalPath(pathsToCheck: readonly string[], resources: readonly InternalPathResource[]): InternalPathDecision {
  return checkInternalPath(pathsToCheck, resources, 'editable');
}

export function checkReadableInternalPath(pathsToCheck: readonly string[], resources: readonly InternalPathResource[]): InternalPathDecision {
  return checkInternalPath(pathsToCheck, resources, 'readable');
}

/** Reference internal-resource exemption adapted to Ocean structured tools.
 * Only the native Host may enable this branch; arbitrary file/shell/MCP tools
 * cannot obtain internal authority by supplying a path or resource name.
 */
export function internalResourceToolGrant(toolName: string, input: unknown): 'projectMemory' | 'plan' | undefined {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return undefined;
  const args = input as Record<string, unknown>;
  const only = (...keys: string[]) => Object.keys(args).every(key => keys.includes(key));
  if (toolName === 'project_memory') {
    const validKey = typeof args.key === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(args.key);
    if (args.action === 'list' && only('action')) return 'projectMemory';
    if (args.action === 'forget' && validKey && only('action', 'key')) return 'projectMemory';
    if (args.action === 'save' && validKey && typeof args.text === 'string' &&
        args.text.trim().length > 0 && args.text.length <= 4096 && only('action', 'key', 'text')) return 'projectMemory';
  }
  if (toolName === 'task_plan') {
    const validSubject = (value: unknown) => typeof value === 'string' && value.trim().length > 0 && value.length <= 500;
    if ((args.action === 'list' || args.action === 'exit') && only('action')) return 'plan';
    if (args.action === 'start' && Array.isArray(args.subjects) && args.subjects.length > 0 &&
        args.subjects.length <= 100 && args.subjects.every(validSubject) && only('action', 'subjects')) return 'plan';
    if (args.action === 'add' && validSubject(args.subject) && only('action', 'subject')) return 'plan';
    if (args.action === 'update' && typeof args.id === 'string' && args.id.length > 0 && args.id.length <= 32 &&
        ['todo', 'doing', 'done', 'failed'].includes(String(args.status)) && only('action', 'id', 'status')) return 'plan';
  }
  return undefined;
}

/** Host supplies fresh lexical/resolved forms and evaluates its active policy.
 * A path-specific restriction must survive alias resolution and implicit mode
 * grants. This reducer does not replace Host workspace/credential checks.
 */
export interface FilesystemToolPermissionContext extends FilesystemPermissionContext {
  mode: PermissionMode;
  autoPolicies?: AutoPolicies;
  planning?: boolean;
  pathsToCheck: readonly string[];
  evaluate: (candidate: string) => import('../permission-policy.js').PermissionDecision;
  /** Host proof of the actual working-root boundary. */
  outsideWorkingDirectory?: boolean;
  explicitReadAllowed?: boolean;
  explicitEditAllowed?: boolean;
  /** Host metadata proof: the requested path is itself an existing directory. */
  targetIsDirectory?: boolean;
  /** Host path-alias evidence (docs/specs/permissions-and-approval.md):
   * the lexical path reaches its target through a symbolic link, or
   * its identity could not be verified. Such a path never earns a
   * deterministic allow or a plain default ask; an otherwise
   * ordinary in-workspace target downgrades to an unproven ask.
   * Hard denies and real restriction asks keep their own reason. */
  aliasNotice?: 'symlink-alias' | 'validation-failed';
  /** Fresh Host-owned resource evidence, never constructed from tool arguments. */
  internalResources?: readonly InternalPathResource[];
}

export type FilesystemToolPermissionResult = {
  behavior: 'allow' | 'ask' | 'deny';
  reason: string;
  requiresResolvedApproval?: boolean;
  requiresWorkingDirectory?: boolean;
  internalResource?: true;
  /** Plain default ask inside the working roots: no rule, safety or
   * boundary restriction produced it, so Auto may classify it and
   * bypass may pass it like any ordinary default ask. */
  defaultAsk?: true;
  /** Structured real reason for an ask/deny, for localized surfaces. */
  notice?: PermissionNotice;
  /** The ask only means the path could not be proven ordinary
   * (symbolic-link alias or unverified identity): Manual cards it,
   * Auto sends it to the classifier. Restriction asks never set it. */
  unproven?: true;
  suggestions?: readonly FilesystemPermissionSuggestion[];
};

/** Reference PermissionUpdate suggestion shape. These are proposals, never
 * an applied grant. The approval Host must validate and apply an explicit
 * user choice before changing session state.
 */
export type FilesystemPermissionSuggestion =
  | { type: 'setAutoPolicy'; policy: 'acceptEdits'; enabled: true; destination: 'session' }
  | { type: 'addRules'; rules: readonly { toolName: 'Read'; ruleContent: string }[]; behavior: 'allow'; destination: 'session' }
  | { type: 'addRules'; rules: readonly { toolName: 'Bash'; ruleContent: string }[]; behavior: 'allow'; destination: 'localSettings' }
  | { type: 'addDirectories'; directories: readonly string[]; destination: 'session' };

export function createReadRuleSuggestion(dirPath: string): FilesystemPermissionSuggestion | undefined {
  if (!path.isAbsolute(dirPath) || dirPath === path.parse(dirPath).root ||
      hasSuspiciousWindowsPathPattern(dirPath)) return undefined;
  let pathForPattern = path.normalize(dirPath).split(sep).join('/');
  if (process.platform === 'win32' && /^[a-z]:\//i.test(pathForPattern)) {
    pathForPattern = '/' + pathForPattern[0].toLowerCase() + pathForPattern.slice(2);
  }
  if (!posix.isAbsolute(pathForPattern) || pathForPattern.startsWith('//')) return undefined;
  // Escape literal gitignore metacharacters, not the appended recursive suffix.
  pathForPattern = pathForPattern.replace(/[\\*?\[\]]/g, '\\$&');
  return {
    type: 'addRules',
    rules: [{ toolName: 'Read', ruleContent: '/' + pathForPattern.replace(/\/+$/, '') + '/**' }],
    behavior: 'allow', destination: 'session',
  };
}

export function generateSuggestions(
  context: FilesystemToolPermissionContext,
  operation: 'read' | 'write' | 'create',
): FilesystemPermissionSuggestion[] {
  if (context.pathsToCheck.length < 2 || context.pathsToCheck.some(candidate =>
      !path.isAbsolute(candidate) || hasSuspiciousWindowsPathPattern(candidate))) return [];
  const decisions = context.pathsToCheck.map(context.evaluate);
  if (decisions.some(result => result.managedRulesOnly || result.action === 'deny' ||
      (result.action === 'ask' && result.source !== 'default'))) return [];
  const [original, ...resolved] = context.pathsToCheck;
  if (operation !== 'read' && !checkPathSafetyForAutoEdit(original, resolved, context).safe) return [];
  const outside = context.outsideWorkingDirectory ?? !pathInAllowedWorkingPath(context.pathsToCheck, [...allWorkingDirectories(context)]);
  const dirs = [...new Set(context.pathsToCheck.map(candidate => context.targetIsDirectory ? candidate : path.dirname(candidate)))];
  // Suggest acceptEdits whenever it is not already on: Manual/planning, and
  // Auto without the switch (the default) still asks for edits, so the
  // suggestion is what lets an approved edit proceed without re-asking.
  const shouldSuggestAcceptEdits = context.autoPolicies?.acceptEdits !== true;
  if (operation === 'read' && outside) {
    return dirs.map(createReadRuleSuggestion).filter((suggestion): suggestion is FilesystemPermissionSuggestion => suggestion !== undefined);
  }
  const updates: FilesystemPermissionSuggestion[] = shouldSuggestAcceptEdits
    ? [{ type: 'setAutoPolicy', policy: 'acceptEdits', enabled: true, destination: 'session' }] : [];
  if (operation !== 'read' && outside) {
    // Do not propose a filesystem root or network share as a session root.
    if (dirs.some(dir => dir === path.parse(dir).root || hasSuspiciousWindowsPathPattern(dir))) return [];
    updates.push({ type: 'addDirectories', directories: dirs, destination: 'session' });
  }
  return updates;
}

function checkFilesystemToolPermission(context: FilesystemToolPermissionContext, operation: 'read' | 'write'): FilesystemToolPermissionResult {
  const { pathsToCheck, evaluate, mode } = context;
  const dontAsk = mode === 'auto' && context.autoPolicies?.dontAsk === true;
  const planning = context.planning === true;
  if (pathsToCheck.length < 2 || pathsToCheck.some(candidate => !path.isAbsolute(candidate))) {
    return { behavior: 'deny', reason: 'Missing Host-resolved filesystem path evidence.' };
  }
  const decisions = pathsToCheck.map(evaluate);
  const denied = decisions.find(result => result.action === 'deny');
  if (denied) {
    return {
      behavior: 'deny', reason: denied.reason,
      notice: denied.source === 'plan' ? 'planning-denied'
        : denied.source === 'deny-rule' || denied.source === 'rule'
          ? 'rule-denied' : 'restriction-denied',
    };
  }
  // Protected write targets hard-deny at evaluate time (docs/specs/permissions-and-approval.md): no approval card, no allow entry, in every mode. The
  // lexical and resolved forms both count, so a symlink into the
  // protected tree denies exactly like naming it directly. Host
  // internal resources are the one carve-out, checked below.
  if (operation === 'write' && !context.internalResources?.length) {
    const roots = [...allWorkingDirectories(context)];
    if (pathsToCheck.some(candidate =>
      isProtectedWriteTarget(candidate, roots))) {
      return {
        behavior: 'deny', notice: 'protected-denied',
        reason: 'Protected configuration cannot be written through file tools. '
          + 'Use the settings interface; only a working root\'s '
          + '.ocean/launch.json is writable.',
      };
    }
  }
  const request = pathsToCheck[0];
  const resolved = pathsToCheck.slice(1);
  const restricted = decisions.find(result => result.action === 'ask' && result.source !== 'default');
  if (restricted) {
    // A real restriction ask outranks the alias downgrade: it cards
    // in every tier and the classifier cannot overturn it.
    return {
      behavior: 'ask', reason: restricted.reason,
      notice: restricted.source === 'rule' ? 'rule-ask' : 'restriction-ask',
      requiresResolvedApproval: request !== resolved[0],
      requiresWorkingDirectory: context.outsideWorkingDirectory,
    };
  }
  const suspicious = pathsToCheck.some(hasSuspiciousWindowsPathPattern);
  const safety = operation === 'write' ? checkPathSafetyForAutoEdit(request, resolved, context) : { safe: true as const };
  if (suspicious || !safety.safe) {
    return {
      behavior: dontAsk ? 'deny' : 'ask',
      notice: dontAsk ? 'restriction-denied' : 'restriction-ask',
      reason: !safety.safe ? safety.message : 'Suspicious filesystem path requires manual verification.',
      requiresResolvedApproval: request !== resolved[0], requiresWorkingDirectory: context.outsideWorkingDirectory,
    };
  }
  // Reference internal Read/Edit carve-out. Keep Ocean's explicit
  // restrictions, credential checks and sensitive-path safety ahead of the
  // exemption; managed-only, the Auto non-interactive policy and planning
  // writes remain restrictive.
  if (context.internalResources?.length && !dontAsk &&
      !(operation === 'write' && planning) &&
      !decisions.some(result => result.managedRulesOnly)) {
    const internal = operation === 'read'
      ? checkReadableInternalPath(pathsToCheck, context.internalResources)
      : checkEditableInternalPath(pathsToCheck, context.internalResources);
    if (internal.behavior === 'allow') return { behavior: 'allow', reason: internal.reason, internalResource: true };
  }
  const outside = context.outsideWorkingDirectory ?? !pathInAllowedWorkingPath(pathsToCheck, [...allWorkingDirectories(context)]);
  if (outside) {
    if (operation === 'read' && context.explicitReadAllowed) return { behavior: 'allow', reason: 'Read or Edit rule authorizes the resolved target.' };
    if (operation === 'write' && context.explicitEditAllowed) return { behavior: 'allow', reason: 'Explicit Edit rule authorizes the resolved target.' };
    if (dontAsk || decisions.some(result => result.managedRulesOnly)) return { behavior: 'deny', notice: 'outside-workspace-denied', reason: 'Path is outside allowed working directories.' };
    return {
      behavior: 'ask', notice: 'restriction-ask', reason: 'Path is outside allowed working directories.',
      requiresWorkingDirectory: true, requiresResolvedApproval: request !== resolved[0],
      suggestions: generateSuggestions(context, operation),
    };
  }
  // A symbolic-link alias (or unverified path identity) to an
  // ordinary in-workspace target never earns the deterministic
  // allow or the plain default ask above it: it downgrades to an
  // unproven ask naming the real reason, with no rule/policy
  // suggestion that could launder it (docs/specs/permissions-and-approval.md).
  if (context.aliasNotice) {
    return {
      behavior: 'ask', unproven: true, notice: context.aliasNotice,
      reason: context.aliasNotice === 'symlink-alias'
        ? 'The path goes through a symbolic link, so it needs confirmation.'
        : 'The path identity could not be verified.',
    };
  }
  const ask = decisions.find(result => result.action === 'ask');
  if (ask) return { behavior: 'ask', reason: ask.reason, requiresResolvedApproval: request !== resolved[0], ...(ask.source === 'default' && request === resolved[0] ? { defaultAsk: true as const } : {}), suggestions: generateSuggestions(context, operation) };
  return { behavior: 'allow', reason: 'All checked filesystem paths are allowed.' };
}

export function checkReadPermissionForTool(context: FilesystemToolPermissionContext): FilesystemToolPermissionResult {
  return checkFilesystemToolPermission(context, 'read');
}

export function checkWritePermissionForTool(context: FilesystemToolPermissionContext): FilesystemToolPermissionResult {
  return checkFilesystemToolPermission(context, 'write');
}
