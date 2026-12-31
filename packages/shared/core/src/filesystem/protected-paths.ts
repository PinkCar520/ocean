import * as path from 'node:path';

/**
 * Protected write paths (docs/specs/permissions-and-approval.md): any `.git` / `.ocean` segment
 * makes a target unwritable through file tools, shell write forms and
 * the UI file writer alike. The exemption list is explicit and closed:
 * only a working root's own `.ocean/launch.json` may be written (still
 * permission-gated and checkpointed). Settings, credential and MCP
 * configuration, checkpoint/session storage and skill/agent definitions
 * stay protected; adding an exemption means changing docs/specs/permissions-and-approval.md first.
 */
export const PROTECTED_PATH_SEGMENTS = ['.git', '.ocean'] as const;

/** Root-relative exempt paths, forward slashes, compared case-insensitively. */
export const PROTECTED_PATH_EXEMPTIONS = ['.ocean/launch.json'] as const;

const lowerSegments = (value: string): string[] =>
  value.split(/[\\/]+/).filter(segment => segment && segment !== '.')
    .map(segment => segment.toLowerCase());

/** A managed worktree lives under a working root's own
 * `.ocean/worktrees/<name>/` and is itself a working root: paths
 * inside it classify by the remainder, so its ordinary files are
 * writable and its own protected segments
 * (`.ocean/worktrees/<name>/.ocean/settings.json`) stay protected.
 * The prefix strips only at the root of the classified path: a
 * nested `sub/.ocean/worktrees/<name>/…` is a lookalike inside an
 * ordinary subdirectory, not a managed worktree, and stays
 * protected. Recursion covers a worktree of a worktree, whose
 * prefix again sits at its own root. */
const stripWorktreePrefix = (segments: string[]): string[] => {
  if (segments.length > 3 && segments[0] === '.ocean'
    && segments[1] === 'worktrees') {
    return stripWorktreePrefix(segments.slice(3));
  }
  return segments;
};

/** True when root-relative segments hit a protected segment and are not
 * exactly an exempt path. Nested `sub/.ocean/launch.json` is protected:
 * only the root's own launch configuration is exempt. */
export function isProtectedRelativePath(relative: string): boolean {
  const segments = stripWorktreePrefix(lowerSegments(relative));
  if (!segments.some(segment =>
    (PROTECTED_PATH_SEGMENTS as readonly string[]).includes(segment))) return false;
  return !(PROTECTED_PATH_EXEMPTIONS as readonly string[])
    .includes(segments.join('/'));
}

/**
 * Classify an absolute write target against the working roots. Inside a
 * root the root-relative form decides. Outside every root, any protected
 * segment still blocks: the exemption belongs to a working root's own
 * `.ocean/launch.json` only, never to a same-named tail elsewhere, and
 * an exact external grant never widens into the protected tree.
 */
export function isProtectedWriteTarget(
  target: string,
  roots: readonly string[],
): boolean {
  const absolute = path.resolve(target);
  for (const root of roots) {
    const relative = path.relative(path.resolve(root), absolute);
    if (relative === '') return true;
    if (relative !== '..' && !relative.startsWith('..' + path.sep)
      && !path.isAbsolute(relative)) {
      return isProtectedRelativePath(relative);
    }
  }
  // Outside every root no worktree prefix strips: a managed
  // worktree is only ever under a known root, handled above.
  return lowerSegments(absolute).some(segment =>
    (PROTECTED_PATH_SEGMENTS as readonly string[]).includes(segment));
}

/** True only for a working root's own exempt `.ocean/launch.json`. */
export function isExemptLaunchTarget(
  target: string,
  roots: readonly string[],
): boolean {
  const absolute = path.resolve(target);
  return roots.some(root =>
    lowerSegments(path.relative(path.resolve(root), absolute)).join('/')
      === PROTECTED_PATH_EXEMPTIONS[0]);
}

/**
 * Literal classification for the permission evaluate stage. With the
 * host's working roots known, an absolute target classifies exactly
 * against them, so only a root's own `.ocean/worktrees/<name>/`
 * prefix strips and a nested lookalike stays protected. Root-less,
 * a relative protected path is protected, and an absolute protected
 * path is protected unless it ends in the exempt tail form (the host
 * re-checks that tail against its real roots before anything
 * executes, so a nested same-named file still denies there); a
 * worktree-shaped absolute path without known roots cannot prove it
 * sits at a root, so it stays protected here. Never grants anything
 * by itself.
 */
export function isProtectedLiteralPath(
  target: string,
  roots?: readonly string[],
): boolean {
  if (!path.isAbsolute(target)) return isProtectedRelativePath(target);
  if (roots?.length) return isProtectedWriteTarget(target, roots);
  const segments = lowerSegments(target);
  if (!segments.some(segment =>
    (PROTECTED_PATH_SEGMENTS as readonly string[]).includes(segment))) {
    return false;
  }
  return segments.slice(-2).join('/') !== PROTECTED_PATH_EXEMPTIONS[0];
}

/** Creating the root's `.ocean` directory itself is the launch.json
 * parent step, not a protected write; anything beneath it still is. */
export function isProtectedDirectoryCreation(
  target: string,
  roots: readonly string[],
): boolean {
  const absolute = path.resolve(target);
  const isOceanDir = roots.some(root =>
    path.relative(path.resolve(root), absolute).toLowerCase() === '.ocean');
  return !isOceanDir && isProtectedWriteTarget(absolute, roots);
}
