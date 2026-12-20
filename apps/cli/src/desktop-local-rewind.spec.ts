import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Checkpoints } from '@ocean/core/checkpoints';
import { DesktopLocalRewind } from './desktop-local-rewind.js';

describe('desktop local rewind checkpoints', () => {
  let home: string;
  let workspace: string;
  let rewind: DesktopLocalRewind;
  const sessionId = 'session-rewind';

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'ocean-rewind-home-'));
    workspace = mkdtempSync(join(tmpdir(), 'ocean-rewind-ws-'));
    rewind = new DesktopLocalRewind(home, 'tester');
  });
  afterEach(() => {
    rmSync(home, { recursive: true, force: true });
    rmSync(workspace, { recursive: true, force: true });
  });

  /** One write-tool change in a turn, journaled like the real tools. */
  async function turnWrite(
    turnIndex: number, file: string, content: string | null,
  ): Promise<string> {
    await rewind.beginTurn({
      sessionId, workspace, effectiveWorkspace: workspace,
      turnIndex, prompt: `turn ${turnIndex}`,
    });
    const checkpointId = await new Checkpoints(
      { cwd: workspace, userId: 'tester', sessionId }, home,
    ).change([{ path: file, content }]);
    await rewind.recordCheckpoint({
      sessionId, workspace, turnIndex, checkpointId, filePath: file,
    });
    return checkpointId;
  }

  test('rewind restores modified files, deletes created files, keeps outside files', async () => {
    writeFileSync(join(workspace, 'keep.txt'), 'original');
    await turnWrite(0, 'keep.txt', 'turn zero edit');
    await turnWrite(1, 'created.txt', 'made in turn one');
    await turnWrite(1, 'keep.txt', 'turn one edit');
    // Outside the snapshots: created by hand, never journaled.
    writeFileSync(join(workspace, 'manual.txt'), 'do not delete');

    const preview = await rewind.previewTurn(sessionId, workspace, 1);
    expect(preview.restore).toEqual(['keep.txt']);
    expect(preview.remove).toEqual(['created.txt']);
    expect(preview.conflicts).toEqual([]);

    await rewind.applyTurn({
      sessionId, workspace, turnIndex: 1, retainedTurns: 2,
    });
    expect(readFileSync(join(workspace, 'keep.txt'), 'utf8')).toBe('turn zero edit');
    expect(existsSync(join(workspace, 'created.txt'))).toBe(false);
    expect(readFileSync(join(workspace, 'manual.txt'), 'utf8')).toBe('do not delete');

    const list = await rewind.list(sessionId, workspace);
    expect(list.turns.map(turn => turn.turnIndex)).toEqual([0]);
    expect(list.fork).toMatchObject({ turnIndex: 1, retainedTurns: 2 });
    expect(list.limits.maxFileBytes).toBe(2 * 1024 * 1024);
  });

  test('external edit after the turn conflicts and nothing is overwritten', async () => {
    writeFileSync(join(workspace, 'a.txt'), 'before');
    await turnWrite(0, 'a.txt', 'agent edit');
    await turnWrite(0, 'b.txt', 'created');
    writeFileSync(join(workspace, 'a.txt'), 'user edit after');

    const preview = await rewind.previewTurn(sessionId, workspace, 0);
    expect(preview.conflicts).toEqual(['a.txt']);
    await expect(rewind.applyTurn({
      sessionId, workspace, turnIndex: 0, retainedTurns: 0,
    })).rejects.toThrow('Rewind conflict');
    // No partial rollback: the created file is still there too.
    expect(readFileSync(join(workspace, 'a.txt'), 'utf8')).toBe('user edit after');
    expect(existsSync(join(workspace, 'b.txt'))).toBe(true);
  });

  test('a symlinked target is a conflict, never followed', async () => {
    writeFileSync(join(workspace, 'a.txt'), 'before');
    await turnWrite(0, 'a.txt', 'agent edit');
    writeFileSync(join(workspace, 'elsewhere.txt'), 'agent edit');
    rmSync(join(workspace, 'a.txt'));
    symlinkSync(join(workspace, 'elsewhere.txt'), join(workspace, 'a.txt'));
    // The journal itself refuses symlink targets: preview blocks with
    // an error instead of following the link.
    await expect(rewind.previewTurn(sessionId, workspace, 0))
      .rejects.toThrow('symlink');
  });

  test('single checkpoint revert uses the same rollback without a fork', async () => {
    writeFileSync(join(workspace, 'a.txt'), 'before');
    const checkpointId = await turnWrite(0, 'a.txt', 'agent edit');

    const preview = await rewind.previewCheckpoint(sessionId, workspace, checkpointId);
    expect(preview.restore).toEqual(['a.txt']);
    await rewind.applyCheckpoint(sessionId, workspace, checkpointId);
    expect(readFileSync(join(workspace, 'a.txt'), 'utf8')).toBe('before');

    const list = await rewind.list(sessionId, workspace);
    expect(list.fork).toBeUndefined();
    expect(list.turns).toHaveLength(1);
    // Reverting again is a no-op preview, not an error.
    await expect(
      rewind.previewCheckpoint(sessionId, workspace, checkpointId),
    ).resolves.toMatchObject({ restore: [], remove: [], conflicts: [] });
  });

  test('later edit blocks reverting an earlier checkpoint of the same file', async () => {
    writeFileSync(join(workspace, 'a.txt'), 'before');
    const first = await turnWrite(0, 'a.txt', 'first edit');
    await turnWrite(1, 'a.txt', 'second edit');
    const preview = await rewind.previewCheckpoint(sessionId, workspace, first);
    expect(preview.conflicts).toEqual(['a.txt']);
  });
});
