import { lstat, open } from 'node:fs/promises';
import { constants } from 'node:fs';
import { createFileStateCacheWithSizeLimit, READ_FILE_STATE_CACHE_SIZE, type FileStateCache } from './fileStateCache.js';
import type { ToolContext, DeepImmutable } from '../types.js';

type Scope = DeepImmutable<Pick<ToolContext, 'userId' | 'sessionId' | 'cwd'>>;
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

/** Read only the bounded checkpoint-sized baseline using an open descriptor.
 * Do not follow a symlink substituted after path authorization. */
async function currentText(filePath: string): Promise<{ content: string; timestamp: number }> {
  const handle = await open(filePath, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const before = await handle.stat();
    if (!before.isFile() || before.size > 2 * 1024 * 1024) throw new Error('Checkpoint requires a regular text file up to 2 MB');
    const buffer = Buffer.alloc(before.size + 1);
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length);
      if (!bytesRead) break;
      length += bytesRead;
    }
    const after = await handle.stat();
    const visible = await lstat(filePath);
    if (length !== before.size || after.size !== before.size || after.mtimeMs !== before.mtimeMs ||
        visible.dev !== after.dev || visible.ino !== after.ino || visible.mtimeMs !== after.mtimeMs) {
      throw new Error('File changed during state capture. Read it again.');
    }
    const content = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buffer.subarray(0, length));
    if (content.includes('\0')) throw new Error('Binary checkpoints are unsupported');
    return { content, timestamp: after.mtimeMs };
  } finally { await handle.close(); }
}

/** Bind a previously observed overwrite to the checkpoint's atomic comparison. */
export async function observedWriteBaseline(state: FileStateCache, filePath: string): Promise<string | undefined> {
  if (!state.has(filePath)) return undefined;
  await assertObservedFileUnchanged(state, filePath);
  const current = await currentText(filePath);
  if (state.get(filePath)?.timestamp !== current.timestamp) throw new Error('File has been modified since read. Read it again before attempting to write it.');
  return current.content;
}

/** Successful writes refresh the reference state with the committed content.
 * If concurrent replacement prevents verification, keep a stale sentinel
 * rather than claim the mutation failed after it already committed. */
export async function refreshWrittenFileState(state: FileStateCache, filePath: string, expectedContent: string): Promise<void> {
  let timestamp = Number.NaN;
  try {
    const current = await currentText(filePath);
    if (current.content === expectedContent) timestamp = current.timestamp;
  } catch { /* Unverified state must force a subsequent Read. */ }
  state.set(filePath, { content: expectedContent, timestamp, offset: undefined, limit: undefined });
}
