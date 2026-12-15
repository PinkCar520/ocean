// Ocean Host authorization for the migrated native search engine.
// Never give ripgrep a recursive content-search root: enumerate names, verify
// every lexical and canonical path under the live Read policy, then pass only
// the approved regular-file paths to the native subprocess.
import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import ignore from 'ignore'
import type { ToolContext } from '../types.js'
import { SecurityEngine } from './security.js'
import { ripGrep } from './ripgrep.js'

// External search uses a call-bound Read rule, not a working directory.
// Conservatively limit its
// pattern grammar so a pattern cannot initiate a traversal above the
// approved search root (including through brace expansion).
function assertExternalSearchPattern(pattern: string, context: ToolContext): void {
  if (!context.authorizeExternalRead) return;
  if (path.isAbsolute(pattern) || /^[a-z]:/i.test(pattern) || pattern.includes('..') || /[{}\\\\]/.test(pattern)) {
    throw new Error('External search requires a relative glob without parent traversal, braces or backslashes.');
  }
}

// Read root and nested ignore files only within the authorized search
// scope. For a workspace subdirectory inherit rules from the workspace
// root; an external Read grant never authorizes its ancestors.
function searchIgnore(root: string, workspace: string, security: SecurityEngine, canRead?: (file: string) => boolean, signal?: AbortSignal) {
  const inside = (parent: string, child: string) => {
    const relative = path.relative(parent, child);
    return !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep);
  };
  const base = inside(workspace, root) ? workspace : root;
  const cache = new Map<string, Promise<ReturnType<typeof ignore>>>();
  const readMatcher = (dir: string) => {
    const existing = cache.get(dir);
    if (existing) return existing;
    const pending = (async () => {
      const matcher = ignore();
      for (const name of ['.gitignore', '.ignore', '.rgignore']) {
        signal?.throwIfAborted();
        const lexical = path.join(dir, name);
        if (canRead && !canRead(lexical)) continue;
        try {
          security.assertReadablePath(lexical);
          const resolved = await security.resolveReadablePath(lexical);
          if (canRead && !canRead(resolved)) continue;
          const info = await fs.stat(resolved);
          if (!info.isFile() || info.size > 128 * 1024) continue;
          matcher.add(await fs.readFile(resolved, 'utf8'));
        } catch { /* absent or unauthorized ignore files are not read */ }
      }
      return matcher;
    })();
    cache.set(dir, pending);
    return pending;
  };
  return async (relative: string): Promise<boolean> => {
    signal?.throwIfAborted();
    if (!relative || path.isAbsolute(relative) || relative.split(path.sep).some(part => part === '..' || part === '.')) return false;
    const file = path.resolve(root, relative);
    if (!inside(root, file)) return false;
    const segments = path.relative(base, file).split(path.sep);
    const active: { dir: string; matcher: ReturnType<typeof ignore> }[] = [];
    const matches = (target: string, directory: boolean) => {
      let ignored = false;
      for (const { dir, matcher } of active) {
        const name = path.relative(dir, target).split(path.sep).join('/');
        if (!name || name.startsWith('../') || name === '..') continue;
        const result = matcher.test(name + (directory ? '/' : ''));
        if (result.ignored) ignored = true;
        else if (result.unignored) ignored = false;
      }
      return ignored;
    };
    let dir = base;
    active.push({ dir, matcher: await readMatcher(dir) });
    for (const segment of segments.slice(0, -1)) {
      signal?.throwIfAborted();
      dir = path.join(dir, segment);
      // A rule excluding a parent directory prevents descendant ignore
      // files from resurrecting it (Git/ripgrep-style pruning).
      if (matches(dir, true)) return true;
      active.push({ dir, matcher: await readMatcher(dir) });
    }
    return matches(file, false);
  };
}



const protectedDirectories = ['.git', '.svn', '.hg', '.bzr', '.jj', '.sl', 'node_modules', '.ocean/worktrees']
export const nativeSearchExclusions = protectedDirectories.flatMap(dir => ['--glob', '!**/' + dir + '/**'])
const inside = (root: string, child: string) => {
  const relative = path.relative(root, child)
  return !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep)
}

export async function authorizedRipgrep(
  searchArgs: string[],
  filters: { globs: string[]; type?: string },
  target: string,
  mode: 'content' | 'files_with_matches' | 'count',
  context: ToolContext,
  canRead?: (file: string) => boolean,
): Promise<string[]> {
  const signal = context.signal ?? new AbortController().signal
  const security = new SecurityEngine(context.cwd, context.getAdditionalWorkingRoots?.() ?? context.additionalWorkingRoots, context.authorizeExternalRead)
  const workspace = await fs.realpath(context.cwd)
  const lexicalRoot = path.resolve(workspace, target)
  security.assertReadablePath(lexicalRoot)
  const searchRoot = await security.resolveReadablePath(lexicalRoot)
  if (canRead && (!canRead(lexicalRoot) || !canRead(searchRoot))) throw new Error('Search path denied by active read policy.')
  context.verifyCheckpointPolicy?.()
  const filterArgs: string[] = []
  for (const glob of filters.globs) {
    const pattern = glob.startsWith('!') ? glob.slice(1) : glob
    if (!pattern) throw new Error('Grep exclusion glob must not be empty.')
    assertExternalSearchPattern(pattern, context)
    filterArgs.push('--glob', glob)
  }
  if (filters.type) filterArgs.push('--type', filters.type)
  const rootStat = await fs.stat(searchRoot)
  if (!rootStat.isDirectory() && !rootStat.isFile()) throw new Error('Search path is not a regular file or directory.')
  // Do not let rg open ignore files on its own. Read only policy-approved
  // ignore files through the Host's existing ignore evaluator.
  const candidates = await ripGrep([
    '--files', '--null', '--hidden', '--no-ignore', '--sort=path', ...filterArgs, ...nativeSearchExclusions,
  ], searchRoot, signal, { delimiter: '\0' })
  const ignored = rootStat.isFile() ? () => false : searchIgnore(lexicalRoot, workspace, security, canRead, signal)
  const approved = new Map<string, string>()
  for (const candidate of candidates) {
    signal.throwIfAborted()
    const absolute = path.resolve(searchRoot, candidate)
    if (!inside(searchRoot, absolute)) continue
    const relative = path.relative(searchRoot, absolute)
    if (await ignored(relative)) continue
    const lexical = rootStat.isFile() ? lexicalRoot : path.join(lexicalRoot, relative)
    try {
      if (canRead && (!canRead(lexical) || !canRead(absolute))) continue
      security.assertReadablePath(lexical)
      const canonical = await security.resolveReadablePath(lexical)
      if (!inside(searchRoot, canonical) || (canRead && !canRead(canonical))) continue
      if (!(await fs.stat(canonical)).isFile()) continue
      // Newline-delimited native content records cannot safely represent a
      // newline in the filename. Keep NUL-delimited filename mode lossless.
      if (mode !== 'files_with_matches' && /[\r\n]/.test(canonical)) throw new Error('Grep content cannot represent a newline in a filename.')
      approved.set(canonical, lexical)
    } catch (error) {
      if (error instanceof Error && error.message.startsWith('Grep content cannot')) throw error
      // Missing or unauthorized paths are not passed to the content reader.
    }
  }
  // An empty authorized set still validates the regex: rg sees an empty
  // stream, never an unauthorized filesystem target.
  if (!approved.size) {
    await ripGrep([...searchArgs, '--no-ignore', '--with-filename', '--no-heading'], '-', signal, { cwd: workspace })
    return []
  }
  const results: string[] = []
  let totalBytes = 0
  const run = async (files: string[]) => {
    signal.throwIfAborted()
    context.verifyCheckpointPolicy?.()
    for (const file of files) {
      const lexical = approved.get(file)!
      if (await security.resolveReadablePath(lexical) !== file ||
          (canRead && (!canRead(lexical) || !canRead(file))) ||
          !(await fs.stat(file)).isFile()) throw new Error('Search permission or filesystem identity changed.')
    }
    const batch = await ripGrep([
      ...searchArgs, '--no-ignore', '--with-filename', '--no-heading', '--null', '--sort=path',
    ], files, signal, { delimiter: mode === 'files_with_matches' ? '\0' : '\n' })
    context.verifyCheckpointPolicy?.()
    for (const file of files) {
      const lexical = approved.get(file)!
      if (await security.resolveReadablePath(lexical) !== file || (canRead && (!canRead(lexical) || !canRead(file)))) {
        throw new Error('Search permission or filesystem identity changed.')
      }
    }
    for (const record of batch) {
      totalBytes += Buffer.byteLength(record) + 1
      if (totalBytes > 20_000_000) throw new Error('Ripgrep output exceeded the 20 MB limit. Narrow the search.')
      if (mode === 'files_with_matches') {
        if (!approved.has(record)) throw new Error('Unexpected native search result path.')
        results.push(record)
      } else if (record === '--') {
        results.push(record)
      } else {
        const boundary = record.indexOf('\0')
        if (boundary < 1) throw new Error('Invalid native search result record.')
        const file = record.slice(0, boundary)
        if (!approved.has(file)) throw new Error('Unexpected native search result path.')
        results.push(path.relative(context.cwd, file) + ':' + record.slice(boundary + 1))
      }
    }
  }
  // Windows and Unix have different argv limits. Bound each batch without
  // shell interpretation or converting the path list to a glob.
  let files: string[] = []
  let bytes = 0
  for (const file of [...approved.keys()].sort((a, b) => a.localeCompare(b))) {
    const size = Buffer.byteLength(file) + 8
    if (files.length && (files.length >= 128 || bytes + size > 24000)) {
      await run(files)
      files = []; bytes = 0
    }
    files.push(file); bytes += size
  }
  if (files.length) await run(files)
  return results
}
