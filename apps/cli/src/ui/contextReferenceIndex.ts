import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { realpath } from 'node:fs/promises';
import { isAbsolute, relative, sep } from 'node:path';

const exec = promisify(execFile);
const normalize = (name: string) => name.split(sep).join('/');

/**
 * Use tracked and nonignored untracked files, as in the reference git
 * discovery path. Git is a filter, never an authority for Read permissions.
 * Do not publish raw index entries: only intersect with live safe glob output.
 */
export async function filterReferenceFiles(workspace: string, permittedFiles: readonly string[], signal?: AbortSignal, onProgress?: (files: string[]) => void): Promise<string[]> {
  const cwd = await realpath(workspace);
  const options = { cwd, signal, timeout: 5000, maxBuffer: 16 * 1024 * 1024, encoding: 'utf8' as const };
  let root: string;
  try {
    const result = await exec('git', ['-c', 'core.fsmonitor=false', 'rev-parse', '--show-toplevel'], options);
    root = await realpath(result.stdout.trim());
  } catch (error) {
    if (signal?.aborted) throw signal.reason;
    const failure = error as { code?: string | number; stderr?: string };
    // No Git repository (or no Git installed): retain the guarded glob list.
    // Other Git failures must not silently expose ignored paths.
    if (failure.code === 'ENOENT' || /not a git repository/i.test(failure.stderr ?? '')) return [...permittedFiles];
    throw error;
  }
  const scope = relative(root, cwd);
  if (isAbsolute(scope) || scope === '..' || scope.startsWith('..' + sep)) throw Error('Invalid Git workspace.');
  // Reference fileSuggestions.ts exposes tracked paths first, then merges
  // nonignored untracked paths. Both stages intersect the live guarded glob.
  const tracked = await exec('git', ['-c', 'core.fsmonitor=false', 'ls-files', '-z', '--cached', '--', '.'], options);
  const indexed = new Set(tracked.stdout.split('\0').filter(Boolean).map(normalize));
  signal?.throwIfAborted();
  onProgress?.(permittedFiles.filter(file => indexed.has(normalize(file))));
  const untracked = await exec('git', ['-c', 'core.fsmonitor=false', 'ls-files', '-z', '--others', '--exclude-standard', '--', '.'], options);
  for (const file of untracked.stdout.split('\0').filter(Boolean)) indexed.add(normalize(file));
  signal?.throwIfAborted();
  return permittedFiles.filter(file => indexed.has(normalize(file)));
}
