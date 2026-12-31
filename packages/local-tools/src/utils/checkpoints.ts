import { homedir, tmpdir } from 'node:os';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { Checkpoints as CoreCheckpoints, type ToolContext } from '@ocean/core/checkpoints';
import { atomicWriteFile } from '@ocean/core/file-system';
export type { ToolContext } from '@ocean/core/checkpoints';

/** Native CLI history is private user data, not project source. */
export class Checkpoints extends CoreCheckpoints {
  constructor(context: ToolContext) {
    super(context, homedir());
  }
}

export interface CheckpointChange {
  path: string;
  content: string | null;
  expectedBefore?: string;
}

const inside = (root: string, target: string): boolean => {
  const relative = path.relative(root, target);
  return relative === '' || (relative !== '..'
    && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative));
};

/**
 * Scratchpad and system-temp targets are checkpoint-exempt
 * (docs/specs/permissions-and-approval.md): the write executes with the same permission and
 * conflict checks, but no snapshot is journaled and no checkpoint id
 * is produced. Position decides, never the file name: a workspace
 * file under a temp-hosted workspace still checkpoints.
 */
export async function isCheckpointExempt(
  context: ToolContext & { isCheckpointExemptPath?: (resolved: string) => boolean },
  target: string,
): Promise<boolean> {
  const absolute = path.resolve(context.cwd, target);
  // The host-certified scratchpad exemption wins first: scratchpad
  // writes also carry an internal-resource authorization, and they
  // must not journal. Below that, an exact external-file grant takes
  // precedence over the temp-position exemption (docs/specs/permissions-and-approval.md): a
  // granted file under the system temp directory journals like a
  // workspace write; only ungranted temp targets are exempt.
  if (context.isCheckpointExemptPath?.(absolute)) return true;
  if (context.authorizeExternalEdit?.(absolute, absolute)) return false;
  const roots = [context.cwd,
    ...(context.getAdditionalWorkingRoots?.() ?? context.additionalWorkingRoots ?? [])];
  const resolvedRoots = await Promise.all(roots.map(root =>
    fs.realpath(root).catch(() => path.resolve(root))));
  if (resolvedRoots.some(root => inside(root, absolute))) return false;
  const temp = await fs.realpath(tmpdir()).catch(() => path.resolve(tmpdir()));
  return inside(temp, absolute);
}

/** Write through the checkpoint journal, or directly when exempt. */
export async function changeWithCheckpoint(
  context: ToolContext & { isCheckpointExemptPath?: (resolved: string) => boolean },
  changes: CheckpointChange[],
): Promise<string | undefined> {
  if (changes.length !== 1 || !await isCheckpointExempt(context, changes[0].path)) {
    return new Checkpoints(context).change(changes);
  }
  const [change] = changes;
  const file = path.resolve(context.cwd, change.path);
  context.verifyCheckpointPolicy?.();
  context.signal?.throwIfAborted();
  if (change.expectedBefore !== undefined) {
    const current = await fs.readFile(file, 'utf8').catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (current !== change.expectedBefore) {
      throw new Error('Checkpoint conflict: file changed since read');
    }
  }
  if (change.content === null) {
    await fs.unlink(file).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
    });
    return undefined;
  }
  await fs.mkdir(path.dirname(file), { recursive: true });
  await atomicWriteFile(file, change.content, {
    beforeCommit: async () => {
      context.signal?.throwIfAborted();
      context.verifyCheckpointPolicy?.();
    },
  });
  return undefined;
}
