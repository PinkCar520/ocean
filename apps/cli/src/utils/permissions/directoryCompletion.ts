import { opendir } from 'node:fs/promises';
import * as path from 'node:path';
import { homedir } from 'node:os';
import { resolveWorkingDirectory } from '@ocean/local-tools/utils/permissions/sessionContext.js';

export type DirectorySuggestion = { name: string; path: string };
const cache = new Map<string, { at: number; entries: DirectorySuggestion[] }>();
const TTL = 5 * 60 * 1000;
const MAX_CACHE = 500;
export function parsePartialDirectory(partial: string, workspace: string, home = homedir()) {
  if (partial === '~') return { directory: home, prefix: '' };
  const expanded = /^~[/\\]/.test(partial) ? path.join(home, partial.slice(2)) : partial;
  const resolved = path.resolve(workspace, expanded || '.');
  return !partial || partial.endsWith('/') || partial.endsWith(path.sep)
    ? { directory: resolved, prefix: '' }
    : { directory: path.dirname(resolved), prefix: path.basename(partial) };
}

/** User-operated directory picker only. No tool grant or model input is produced. */
export async function getDirectoryCompletions(partial: string, workspace: string, home = homedir(), signal?: AbortSignal): Promise<DirectorySuggestion[]> {
  if (/[\u0000-\u001f\u007f]/.test(partial)) return [];
  signal?.throwIfAborted();
  const { directory, prefix } = parsePartialDirectory(partial, workspace, home);
  try {
    let hit = cache.get(directory);
    if (hit && Date.now() - hit.at < TTL) { cache.delete(directory); cache.set(directory, hit); }
    else {
      const entries: DirectorySuggestion[] = [];
      const dir = await opendir(directory);
      let scanned = 0;
      for await (const entry of dir) {
        signal?.throwIfAborted();
        if (++scanned > 10000 || entries.length >= 100) break;
        if (entry.isDirectory() && !entry.name.startsWith('.') && !/[\u0000-\u001f\u007f]/.test(entry.name)) {
          entries.push({ name: entry.name + path.sep, path: path.join(directory, entry.name) + path.sep });
        }
      }
      hit = { at: Date.now(), entries: entries.sort((a, b) => a.name.localeCompare(b.name)) };
      cache.delete(directory); cache.set(directory, hit);
      while (cache.size > MAX_CACHE) cache.delete(cache.keys().next().value!);
    }
    signal?.throwIfAborted();
    return hit.entries.filter(entry => entry.name.toLowerCase().startsWith(prefix.toLowerCase())).slice(0, 10);
  } catch { signal?.throwIfAborted(); return []; }
}
export function clearDirectoryCache() { cache.clear(); }

export function validateNewWorkspaceDirectory(input: string, workspace: string, existing: readonly string[], home = homedir()): string {
  if (!input.trim()) throw new Error('Please provide a directory path.');
  const candidate = resolveWorkingDirectory(input, workspace, home);
  for (const root of [resolveWorkingDirectory(workspace, workspace, home), ...existing]) {
    const relative = path.relative(root, candidate);
    if (!relative || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep))) {
      throw new Error('Directory is already accessible within ' + root);
    }
  }
  return candidate;
}
