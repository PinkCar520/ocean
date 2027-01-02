import { lstat, realpath } from 'node:fs/promises';
import * as path from 'node:path';
import type { SecurityPathFs } from '@ocean/local-tools/utils/security.js';

/**
 * Path-alias evidence for permission checks
 * (docs/specs/permissions-and-approval.md).
 *
 * A spelling that differs from the canonical path only by letter
 * case, on a filesystem where both spellings name the same file,
 * is not an alias attack. The proof is per level: the lexical and
 * canonical prefixes are the same file (device + inode) and no
 * level is a symbolic link. A case-insensitive string comparison
 * alone never proves anything — on a case-sensitive filesystem
 * `DOCS` and `docs` are different directories, and only the
 * filesystem evidence can tell the two situations apart.
 */
export type PathAliasKind =
  | 'identical'
  | 'case-only'
  | 'symlink'
  | 'other'
  | 'unproven';

export const defaultPermissionPathFs: SecurityPathFs = { lstat, realpath };

function segmentsOf(target: string): { root: string; parts: string[] } {
  const parsed = path.parse(target);
  return {
    root: parsed.root,
    parts: target.slice(parsed.root.length).split(path.sep)
      .filter(part => part.length > 0),
  };
}

function prefixOf(root: string, parts: readonly string[], count: number): string {
  return count === 0 ? root : path.join(root, ...parts.slice(0, count));
}

const isMissing = (error: unknown): boolean =>
  (error as NodeJS.ErrnoException)?.code === 'ENOENT'
  || (error as NodeJS.ErrnoException)?.code === 'ENOTDIR';

/**
 * Classify how a lexical path relates to its canonical (realpath)
 * form. `symlink` means some level at or below the first differing
 * segment is a symbolic link; `other` means the two spellings are
 * provably different files or differ by more than case; `unproven`
 * means the evidence could not be gathered (missing tail with a
 * case-differing remainder, I/O error, race) and the caller must
 * ask rather than deny or allow deterministically.
 */
export async function classifyPathAlias(
  lexical: string,
  resolved: string,
  fs: SecurityPathFs = defaultPermissionPathFs,
): Promise<PathAliasKind> {
  if (lexical === resolved) return 'identical';
  if (!path.isAbsolute(lexical) || !path.isAbsolute(resolved)) {
    return 'unproven';
  }
  const left = segmentsOf(lexical);
  const right = segmentsOf(resolved);
  const sameShape = left.parts.length === right.parts.length
    && left.root.toLowerCase() === right.root.toLowerCase();
  const caseOnlyShape = sameShape && left.parts.every((part, index) =>
    part === right.parts[index]
    || part.toLowerCase() === right.parts[index].toLowerCase());
  // Levels above the first differing segment are spelled identically
  // in both forms; a link there would already show up as the first
  // difference in the canonical form, so the walk starts there.
  if (left.root !== right.root) {
    if (!caseOnlyShape) return 'other';
    try {
      const [lexicalRoot, resolvedRoot] = await Promise.all([
        fs.lstat(left.root), fs.lstat(right.root),
      ]);
      if (lexicalRoot.isSymbolicLink() || resolvedRoot.isSymbolicLink()) {
        return 'symlink';
      }
      if (lexicalRoot.dev !== resolvedRoot.dev
        || lexicalRoot.ino !== resolvedRoot.ino) return 'other';
    } catch {
      return 'unproven';
    }
  }
  let firstDiff = 0;
  while (firstDiff < Math.min(left.parts.length, right.parts.length)
    && left.parts[firstDiff] === right.parts[firstDiff]) firstDiff++;
  const levels = Math.max(left.parts.length, right.parts.length);
  for (let level = firstDiff; level < levels; level++) {
    const lexicalPrefix = prefixOf(left.root, left.parts, level + 1);
    const resolvedPrefix = prefixOf(right.root, right.parts, level + 1);
    let lexicalInfo;
    let resolvedInfo;
    try {
      lexicalInfo = await fs.lstat(lexicalPrefix);
    } catch (error) {
      if (!isMissing(error)) return 'unproven';
    }
    try {
      resolvedInfo = await fs.lstat(resolvedPrefix);
    } catch (error) {
      if (!isMissing(error)) return 'unproven';
    }
    if (lexicalInfo?.isSymbolicLink() || resolvedInfo?.isSymbolicLink()) {
      return 'symlink';
    }
    if (!lexicalInfo || !resolvedInfo) {
      // A not-yet-existing tail inherits the proof of its existing
      // ancestors only when the remaining segments are spelled
      // identically; a case-differing remainder cannot be proven
      // to name the same future file.
      if (!caseOnlyShape) return 'other';
      const tailIdentical = left.parts.slice(level)
        .every((part, offset) => part === right.parts[level + offset]);
      return tailIdentical && lexicalInfo === resolvedInfo
        ? 'case-only' : 'unproven';
    }
    if (lexicalInfo.dev !== resolvedInfo.dev
      || lexicalInfo.ino !== resolvedInfo.ino) {
      return 'other';
    }
  }
  return caseOnlyShape ? 'case-only' : 'other';
}
