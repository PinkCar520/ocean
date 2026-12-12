// Migrated from restored-src/src/utils/glob.ts. Ocean Host owns filesystem authorization.
import { basename, dirname, isAbsolute, join, sep, relative, resolve } from 'node:path'
import * as fs from 'node:fs/promises'
import { glob as enumerate } from 'glob'
import type { ToolContext } from '../types.js'
import { SecurityEngine } from './security.js'

/**
 * Extracts the static base directory from a glob pattern.
 * The base directory is everything before the first glob special character (* ? [ {).
 * Returns the directory portion and the remaining relative pattern.
 */
export function extractGlobBaseDirectory(pattern: string): {
  baseDir: string
  relativePattern: string
} {
  // Find the first glob special character: *, ?, [, {
  const globChars = /[*?[{]/
  const match = pattern.match(globChars)

  if (!match || match.index === undefined) {
    // No glob characters - this is a literal path
    // Return the directory portion and filename as pattern
    const dir = dirname(pattern)
    const file = basename(pattern)
    return { baseDir: dir, relativePattern: file }
  }

  // Get everything before the first glob character
  const staticPrefix = pattern.slice(0, match.index)

  // Find the last path separator in the static prefix
  const lastSepIndex = Math.max(
    staticPrefix.lastIndexOf('/'),
    staticPrefix.lastIndexOf(sep),
  )

  if (lastSepIndex === -1) {
    // No path separator before the glob - pattern is relative to cwd
    return { baseDir: '', relativePattern: pattern }
  }

  let baseDir = staticPrefix.slice(0, lastSepIndex)
  const relativePattern = pattern.slice(lastSepIndex + 1)

  // Handle root directory patterns (e.g., /*.txt on Unix or C:/*.txt on Windows)
  // When lastSepIndex is 0, baseDir is empty but we need to use '/' as the root
  if (baseDir === '' && lastSepIndex === 0) {
    baseDir = '/'
  }

  // Handle Windows drive root paths (e.g., C:/*.txt)
  // 'C:' means "current directory on drive C" (relative), not root
  // We need 'C:/' or 'C:\' for the actual drive root
  if (process.platform === 'win32' && /^[A-Za-z]:$/.test(baseDir)) {
    baseDir = baseDir + sep
  }

  return { baseDir, relativePattern }
}

export async function glob(
  filePattern: string,
  cwd: string,
  { limit, offset }: { limit: number; offset: number },
  context: ToolContext,
  canRead?: (file: string) => boolean,
): Promise<{ files: string[]; truncated: boolean; searchRoot: string }> {
  context.signal?.throwIfAborted()
  const security = new SecurityEngine(context.cwd, context.getAdditionalWorkingRoots?.() ?? context.additionalWorkingRoots, context.authorizeExternalRead)
  const lexicalRoot = resolve(await fs.realpath(context.cwd), cwd)
  security.assertReadablePath(lexicalRoot)
  const authorizedRoot = await security.resolveReadablePath(lexicalRoot)
  if (canRead && (!canRead(lexicalRoot) || !canRead(authorizedRoot))) throw new Error('Search path denied by active read policy.')
  if (context.authorizeExternalRead && (isAbsolute(filePattern) || /^[a-z]:/i.test(filePattern) || filePattern.includes('..') || /[{}\\\\]/.test(filePattern))) {
    throw new Error('External search requires a relative glob without parent traversal, braces or backslashes.')
  }
  let searchDir = lexicalRoot
  let searchPattern = filePattern

  // Handle absolute paths by extracting the base directory and converting to relative pattern
  // ripgrep's --glob flag only works with relative patterns
  if (isAbsolute(filePattern)) {
    const { baseDir, relativePattern } = extractGlobBaseDirectory(filePattern)
    if (baseDir) {
      searchDir = baseDir
      searchPattern = relativePattern
    }
  }

  // Never expand a pattern into a separate authorization root. The reference
  // static-prefix decomposition is retained; the Host validates the root and
  // every lexical/canonical candidate before reading metadata or returning it.
  const within = (root: string, target: string) => {
    const rel = relative(root, target)
    return !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep)
  }
  if (!within(lexicalRoot, resolve(searchDir)) ||
      /(?:^|[\\/{,])\.\.(?=$|[\\/},])/.test(searchPattern) ||
      /^(?:[a-z]:|[\\/])/i.test(searchPattern)) {
    throw new Error('Glob pattern escapes the authorized search root.')
  }
  const lexicalSearchDir = resolve(searchDir)
  const canonicalSearchDir = await security.resolveReadablePath(lexicalSearchDir)
  if (!within(authorizedRoot, canonicalSearchDir) ||
      (canRead && (!canRead(lexicalSearchDir) || !canRead(canonicalSearchDir)))) {
    throw new Error('Search path denied by active read policy.')
  }
  if (!(await fs.stat(canonicalSearchDir)).isDirectory()) throw new Error('Path is not a directory: ' + cwd)

  // Native ripgrep packaging is tracked separately in P02. There is exactly
  // one enumeration backend here, the existing Node glob dependency. No
  // fallback to the removed core-tools.ts executor. Ignore repository ignore
  // rules by default as in the reference; keep Host protected exclusions.
  const matches = await enumerate(searchPattern, {
    cwd: canonicalSearchDir, nodir: true, dot: true, follow: false,
    ignore: ['**/.git/**', '**/.svn/**', '**/.hg/**', '**/.bzr/**', '**/.jj/**', '**/.sl/**', '**/node_modules/**', '**/.ocean/worktrees/**'],
    signal: context.signal,
  })
  const authorized: { file: string; mtime: number }[] = []
  for (const match of matches) {
    context.signal?.throwIfAborted()
    const lexical = join(lexicalSearchDir, match)
    const candidate = join(canonicalSearchDir, match)
    if (!within(lexicalRoot, lexical) || !within(authorizedRoot, candidate)) continue
    try {
      if (canRead && (!canRead(lexical) || !canRead(candidate))) continue
      security.assertReadablePath(lexical)
      const canonical = await security.resolveReadablePath(lexical)
      if (!within(authorizedRoot, canonical) || (canRead && !canRead(canonical))) continue
      const stat = await fs.stat(canonical)
      if (!stat.isFile()) continue
      authorized.push({ file: candidate, mtime: stat.mtimeMs })
    } catch { /* Missing, unauthorized or unsafe candidates are excluded. */ }
  }
  context.signal?.throwIfAborted()
  // Reference --sort=modified (oldest first); stable tie breaker.
  const absolutePaths = authorized.sort((a, b) => a.mtime - b.mtime || a.file.localeCompare(b.file)).map(item => item.file)

  const truncated = absolutePaths.length > offset + limit
  const files = absolutePaths.slice(offset, offset + limit)

  return { files, truncated, searchRoot: authorizedRoot }
}
