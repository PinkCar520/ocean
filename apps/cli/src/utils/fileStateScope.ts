import { lstat } from 'node:fs/promises';
import { createFileStateCacheWithSizeLimit, READ_FILE_STATE_CACHE_SIZE, type FileStateCache } from './fileStateCache.js';
import type { ToolContext } from '../types.js';

type Scope = Pick<ToolContext, 'userId' | 'sessionId' | 'cwd'>;
export type ReadFileStateFor = (context: Scope) => FileStateCache;

/** Keep only the active user/session/worktree cache per CLI tool set.
 * In-flight calls keep their original object when the scope changes. */
export function createReadFileStateScope(): ReadFileStateFor {
  let key: string | undefined;
  let state: FileStateCache | undefined;
  return context => {
    const next = JSON.stringify([context.userId, context.sessionId, context.cwd]);
    if (!state || key !== next) {
      state = createFileStateCacheWithSizeLimit(READ_FILE_STATE_CACHE_SIZE);
      key = next;
    }
    return state;
  };
}

/** Check observed file timestamps only after Host path authorization.
 * This neither grants permission nor replaces checkpoint conflict checks. */
export async function assertObservedFileUnchanged(state: FileStateCache, filePath: string): Promise<void> {
  const observed = state.get(filePath);
  if (!observed) return;
  const stale = () => new Error('File has been modified since read. Read it again before attempting to write it.');
  const info = await lstat(filePath).catch(error => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw stale();
    throw error;
  });
  if (!info.isFile() || info.isSymbolicLink() || info.mtimeMs !== observed.timestamp) throw stale();
}
