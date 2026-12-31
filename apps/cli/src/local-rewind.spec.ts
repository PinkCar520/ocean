import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import {
  existsSync, mkdtempSync, readFileSync, readdirSync, rmSync,
  symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Checkpoints } from '@ocean/core/checkpoints';
import { LocalRewind } from './local-rewind.js';

describe('local rewind checkpoints (issue 4)', () => {
  let home: string;
  let workspace: string;
  let rewind: LocalRewind;
  const sessionId = 'session-rewind';

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'ocean-rewind-home-'));
    workspace = mkdtempSync(join(tmpdir(), 'ocean-rewind-ws-'));
    rewind = new LocalRewind(home, 'tester');
  });
  afterEach(() => {
    rmSync(home, { recursive: true, force: true });
    rmSync(workspace, { recursive: true, force: true });
  });

  /** One write-tool change in a turn, journaled like the real tools. */
  async function turnWrite(
    turnIndex: number, file: string, content: string | null,
    store: LocalRewind = rewind,
  ): Promise<string> {
    await store.beginTurn({
      sessionId, workspace, effectiveWorkspace: workspace,
      turnIndex, prompt: `turn ${turnIndex}`,
    });
    const checkpointId = await new Checkpoints(
      { cwd: workspace, userId: 'tester', sessionId }, home,
    ).change([{ path: file, content }]);
    const outcome = await store.recordCheckpoint({
      sessionId, workspace, turnIndex, checkpointId, filePath: file,
    });
    expect(outcome.status).toBe('captured');
    return checkpointId;
  }

  function journalFiles(): string[] {
    const root = join(home, '.ocean', 'checkpoints');
    const found: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.name.endsWith('.json')) found.push(full);
      }
    };
    if (existsSync(root)) walk(root);
    return found;
  }

  test('rewind restores modified files, deletes created files, keeps outside files', async () => {
    writeFileSync(join(workspace, 'keep.txt'), 'original');
    await turnWrite(0, 'keep.txt', 'turn zero edit');
    await turnWrite(1, 'created.txt', 'made in turn one');
    await turnWrite(1, 'keep.txt', 'turn one edit');
    // Outside the snapshots: created by hand / shell, never journaled.
    writeFileSync(join(workspace, 'manual.txt'), 'do not delete');

    const preview = await rewind.previewTurn(sessionId, workspace, 1);
    expect(preview.restore).toEqual(['keep.txt']);
    expect(preview.remove).toEqual(['created.txt']);
    expect(preview.conflicts).toEqual([]);
    expect(preview.counts).toEqual({ restored: 2, skipped: 0, failed: 0 });
    expect(preview.scopeNote).toContain('Shell and external');

    const result = await rewind.applyTurn({
      sessionId, workspace, turnIndex: 1, retainedTurns: 2,
    });
    expect(result.counts).toEqual({ restored: 2, skipped: 0, failed: 0 });
    expect(result.conversationTruncated).toBe(true);
    expect(readFileSync(join(workspace, 'keep.txt'), 'utf8')).toBe('turn zero edit');
    expect(existsSync(join(workspace, 'created.txt'))).toBe(false);
    expect(readFileSync(join(workspace, 'manual.txt'), 'utf8')).toBe('do not delete');

    const list = await rewind.list(sessionId, workspace);
    expect(list.turns.map(turn => turn.turnIndex)).toEqual([0]);
    expect(list.fork).toMatchObject({ turnIndex: 1, retainedTurns: 2 });
    expect(list.limits.maxCheckpointsRetained).toBe(100);
    expect(list.limits.retentionDays).toBe(30);
  });

  test('external drift conflicts with a reason and nothing is overwritten', async () => {
    writeFileSync(join(workspace, 'a.txt'), 'before');
    await turnWrite(0, 'a.txt', 'agent edit');
    await turnWrite(0, 'b.txt', 'created');
    writeFileSync(join(workspace, 'a.txt'), 'user edit after');

    const preview = await rewind.previewTurn(sessionId, workspace, 0);
    expect(preview.conflicts).toEqual(['a.txt']);
    expect(preview.conflictReasons['a.txt']).toContain('external drift');
    expect(preview.warnings.join(' ')).toContain('External changes detected');
    await expect(rewind.applyTurn({
      sessionId, workspace, turnIndex: 0, retainedTurns: 0,
    })).rejects.toThrow('Rewind conflict');
    // No partial rollback: the created file is still there too.
    expect(readFileSync(join(workspace, 'a.txt'), 'utf8')).toBe('user edit after');
    expect(existsSync(join(workspace, 'b.txt'))).toBe(true);
    // Conversation-only mode touches no files, so drift does not block it.
    const result = await rewind.applyTurn({
      sessionId, workspace, turnIndex: 0, retainedTurns: 0,
      mode: 'conversation',
    });
    expect(result.counts).toEqual({ restored: 0, skipped: 2, failed: 0 });
    expect(result.warnings.join(' ')).toContain('Code was not restored');
    expect(readFileSync(join(workspace, 'a.txt'), 'utf8')).toBe('user edit after');
  });

  test('deleted tracked file conflicts; created-then-deleted is skipped', async () => {
    writeFileSync(join(workspace, 'a.txt'), 'before');
    await turnWrite(0, 'a.txt', 'agent edit');
    await turnWrite(0, 'new.txt', 'created');
    rmSync(join(workspace, 'a.txt'));
    rmSync(join(workspace, 'new.txt'));

    const preview = await rewind.previewTurn(sessionId, workspace, 0);
    expect(preview.conflicts).toEqual(['a.txt']);
    expect(preview.conflictReasons['a.txt']).toContain('deleted outside');
    expect(preview.skipped).toEqual(['new.txt']);
    await expect(rewind.applyTurn({
      sessionId, workspace, turnIndex: 0, retainedTurns: 0,
    })).rejects.toThrow('Rewind conflict');
    expect(existsSync(join(workspace, 'a.txt'))).toBe(false);
  });

  test('binary replacement is unverifiable and never overwritten', async () => {
    writeFileSync(join(workspace, 'a.txt'), 'before');
    await turnWrite(0, 'a.txt', 'agent edit');
    writeFileSync(join(workspace, 'a.txt'), Buffer.from([0x89, 0x00, 0x01, 0x02]));

    const preview = await rewind.previewTurn(sessionId, workspace, 0);
    expect(preview.conflicts).toEqual(['a.txt']);
    expect(preview.conflictReasons['a.txt']).toContain('binary');
    await expect(rewind.applyTurn({
      sessionId, workspace, turnIndex: 0, retainedTurns: 0,
    })).rejects.toThrow('Rewind conflict');
  });

  test('a symlinked target fails explicitly, never followed, zero restored is not success', async () => {
    writeFileSync(join(workspace, 'a.txt'), 'before');
    const checkpointId = await turnWrite(0, 'a.txt', 'agent edit');
    writeFileSync(join(workspace, 'elsewhere.txt'), 'agent edit');
    rmSync(join(workspace, 'a.txt'));
    symlinkSync(join(workspace, 'elsewhere.txt'), join(workspace, 'a.txt'));

    const preview = await rewind.previewTurn(sessionId, workspace, 0);
    expect(preview.counts.restored).toBe(0);
    expect(preview.failed).toHaveLength(1);
    expect(preview.failed[0].reason).toContain('symlink');
    await expect(rewind.applyCheckpoint(sessionId, workspace, checkpointId))
      .rejects.toThrow('No files were restored');
    expect(readFileSync(join(workspace, 'elsewhere.txt'), 'utf8'))
      .toBe('agent edit');
  });

  test('interrupted checkpoint restores from after-state and skips at target', async () => {
    writeFileSync(join(workspace, 'a.txt'), 'before');
    const checkpointId = await turnWrite(0, 'a.txt', 'agent edit');
    // Simulate a crash after the write but before status=applied.
    for (const file of journalFiles()) {
      const record = JSON.parse(readFileSync(file, 'utf8'));
      if (record.id === checkpointId) {
        record.status = 'prepared';
        writeFileSync(file, JSON.stringify(record));
      }
    }
    let preview = await rewind.previewTurn(sessionId, workspace, 0);
    expect(preview.restore).toEqual(['a.txt']);
    expect(preview.conflicts).toEqual([]);

    // Interrupted the other way: file already back at the target.
    writeFileSync(join(workspace, 'a.txt'), 'before');
    preview = await rewind.previewTurn(sessionId, workspace, 0);
    expect(preview.skipped).toEqual(['a.txt']);
    expect(preview.counts).toEqual({ restored: 0, skipped: 1, failed: 0 });
    const result = await rewind.applyCheckpoint(
      sessionId, workspace, checkpointId);
    expect(result.counts).toEqual({ restored: 0, skipped: 1, failed: 0 });
  });

  test('missing backup fails with counts; turn rewind still forks honestly', async () => {
    writeFileSync(join(workspace, 'a.txt'), 'before');
    const checkpointId = await turnWrite(0, 'a.txt', 'agent edit');
    for (const file of journalFiles()) rmSync(file);

    const preview = await rewind.previewTurn(sessionId, workspace, 0);
    expect(preview.counts).toEqual({ restored: 0, skipped: 0, failed: 1 });
    expect(preview.failed[0].reason).toContain('backup missing');
    await expect(rewind.applyCheckpoint(sessionId, workspace, checkpointId))
      .rejects.toThrow('No files were restored: 1 failed');

    const result = await rewind.applyTurn({
      sessionId, workspace, turnIndex: 0, retainedTurns: 0,
    });
    expect(result.counts).toEqual({ restored: 0, skipped: 0, failed: 1 });
    expect(result.conversationTruncated).toBe(true);
    // Code was NOT restored and the result says so via failed counts.
    expect(readFileSync(join(workspace, 'a.txt'), 'utf8')).toBe('agent edit');
  });

  test('capture failures are recorded with status and reason, never silent', async () => {
    const disabled = new LocalRewind(home, 'tester', { enabled: false });
    const outcome = await disabled.beginTurn({
      sessionId, workspace, effectiveWorkspace: workspace,
      turnIndex: 0, prompt: 'edit something',
    });
    expect(outcome.status).toBe('failed');
    expect(outcome.error).toContain('fileCheckpointingEnabled=false');
    let list = await disabled.list(sessionId, workspace);
    expect(list.turns[0].captureStatus).toBe('failed');
    const preview = await disabled.previewTurn(sessionId, workspace, 0);
    expect(preview.failed[0].reason).toContain('no code restore');

    // recordCheckpoint with a backup that does not exist marks the turn.
    await rewind.beginTurn({
      sessionId, workspace, effectiveWorkspace: workspace,
      turnIndex: 1, prompt: 'second',
    });
    const missing = await rewind.recordCheckpoint({
      sessionId, workspace, turnIndex: 1,
      checkpointId: '123e4567-e89b-12d3-a456-426614174000',
      filePath: 'ghost.txt',
    });
    expect(missing.status).toBe('failed');
    expect(missing.error).toContain('missing or unreadable');
    list = await rewind.list(sessionId, workspace);
    const turn = list.turns.find(entry => entry.turnIndex === 1)!;
    expect(turn.captureStatus).toBe('failed');
    expect(turn.files).toEqual(['ghost.txt']);
  });

  test('recordCheckpoint salvages a turn whose beginTurn never landed', async () => {
    writeFileSync(join(workspace, 'a.txt'), 'before');
    const checkpointId = await new Checkpoints(
      { cwd: workspace, userId: 'tester', sessionId }, home,
    ).change([{ path: 'a.txt', content: 'agent edit' }]);
    const outcome = await rewind.recordCheckpoint({
      sessionId, workspace, turnIndex: 0, checkpointId, filePath: 'a.txt',
    });
    expect(outcome.status).toBe('partial');
    const preview = await rewind.previewTurn(sessionId, workspace, 0);
    expect(preview.restore).toEqual(['a.txt']);
    expect(preview.failed).toHaveLength(1);
    expect(preview.failed[0].reason).toContain('Turn start was not recorded');
  });

  test('retention keeps newest checkpoints; expired code restore fails explicitly', async () => {
    const capped = new LocalRewind(home, 'tester', {
      maxCheckpointsRetained: 2,
    });
    writeFileSync(join(workspace, 'a.txt'), 'v0');
    await turnWrite(0, 'a.txt', 'v1', capped);
    await turnWrite(1, 'a.txt', 'v2', capped);
    await turnWrite(2, 'a.txt', 'v3', capped);

    const list = await capped.list(sessionId, workspace);
    expect(list.turns[0].expired).toBe(true);
    expect(list.turns[0].checkpointIds).toEqual([]);
    expect(list.turns[1].expired).toBeUndefined();
    expect(journalFiles()).toHaveLength(2);

    const preview = await capped.previewTurn(sessionId, workspace, 0);
    expect(preview.failed.some(entry =>
      entry.file === 'a.txt' && entry.reason.includes('snapshot expired')))
      .toBe(true);
    const result = await capped.applyTurn({
      sessionId, workspace, turnIndex: 0, retainedTurns: 0,
    });
    expect(result.counts.failed).toBeGreaterThan(0);
    // Later checkpoints still restored the file to v1; v0 is gone for good
    // and the failed count says so instead of claiming full success.
    expect(readFileSync(join(workspace, 'a.txt'), 'utf8')).toBe('v1');
  });

  test('retention sweep expires snapshots older than the day limit', async () => {
    let now = Date.now();
    const aging = new LocalRewind(home, 'tester', {
      retentionDays: 30, now: () => now,
    });
    writeFileSync(join(workspace, 'a.txt'), 'before');
    await turnWrite(0, 'a.txt', 'agent edit', aging);
    now += 31 * 24 * 60 * 60 * 1000;
    const list = await aging.list(sessionId, workspace);
    expect(list.turns[0].expired).toBe(true);
    expect(journalFiles()).toHaveLength(0);
    const preview = await aging.previewTurn(sessionId, workspace, 0);
    expect(preview.counts).toEqual({ restored: 0, skipped: 0, failed: 1 });
    expect(preview.failed[0].reason).toContain('snapshot expired');
  });

  test('shell use is marked and warned, not counted as tracked', async () => {
    writeFileSync(join(workspace, 'a.txt'), 'before');
    await turnWrite(0, 'a.txt', 'agent edit');
    await rewind.markShellUsed({ sessionId, workspace, turnIndex: 0 });
    const list = await rewind.list(sessionId, workspace);
    expect(list.turns[0].shellUsed).toBe(true);
    const preview = await rewind.previewTurn(sessionId, workspace, 0);
    expect(preview.warnings.join(' ')).toContain('shell changes are');
    expect(preview.counts.failed).toBe(0);
  });

  test('code-only mode restores files without forking the conversation', async () => {
    writeFileSync(join(workspace, 'a.txt'), 'before');
    await turnWrite(0, 'a.txt', 'agent edit');
    const result = await rewind.applyTurn({
      sessionId, workspace, turnIndex: 0, retainedTurns: 0, mode: 'code',
    });
    expect(result.conversationTruncated).toBe(false);
    expect(readFileSync(join(workspace, 'a.txt'), 'utf8')).toBe('before');
    const list = await rewind.list(sessionId, workspace);
    expect(list.turns).toHaveLength(1);
    expect(list.fork).toBeUndefined();
    // Rewinding again reports skipped, not a fresh success.
    const again = await rewind.previewTurn(sessionId, workspace, 0);
    expect(again.counts).toEqual({ restored: 0, skipped: 1, failed: 0 });
  });

  test('single checkpoint revert uses the same rollback without a fork', async () => {
    writeFileSync(join(workspace, 'a.txt'), 'before');
    const checkpointId = await turnWrite(0, 'a.txt', 'agent edit');

    const preview = await rewind.previewCheckpoint(sessionId, workspace, checkpointId);
    expect(preview.restore).toEqual(['a.txt']);
    const result = await rewind.applyCheckpoint(sessionId, workspace, checkpointId);
    expect(result.counts).toEqual({ restored: 1, skipped: 0, failed: 0 });
    expect(readFileSync(join(workspace, 'a.txt'), 'utf8')).toBe('before');

    const list = await rewind.list(sessionId, workspace);
    expect(list.fork).toBeUndefined();
    expect(list.turns).toHaveLength(1);
    // Reverting again is a skipped no-op with honest counts.
    await expect(
      rewind.previewCheckpoint(sessionId, workspace, checkpointId),
    ).resolves.toMatchObject({
      restore: [], remove: [], conflicts: [], skipped: ['a.txt'],
      counts: { restored: 0, skipped: 1, failed: 0 },
    });
  });

  test('later edit blocks reverting an earlier checkpoint of the same file', async () => {
    writeFileSync(join(workspace, 'a.txt'), 'before');
    const first = await turnWrite(0, 'a.txt', 'first edit');
    await turnWrite(1, 'a.txt', 'second edit');
    const preview = await rewind.previewCheckpoint(sessionId, workspace, first);
    expect(preview.conflicts).toEqual(['a.txt']);
    expect(preview.conflictReasons['a.txt']).toContain('external drift');
  });

  test('outside-workspace checkpoint re-verifies with the same authorization', async () => {
    const outside = mkdtempSync(join(tmpdir(), 'ocean-rewind-outside-'));
    try {
      const target = join(outside, 'shared.txt');
      writeFileSync(target, 'before');
      let granted = true;
      const authorize = (lexical: string, resolved: string) =>
        granted && lexical === target && resolved === target;
      await rewind.beginTurn({
        sessionId, workspace, effectiveWorkspace: workspace,
        turnIndex: 0, prompt: 'edit shared',
      });
      const checkpointId = await new Checkpoints(
        { cwd: workspace, userId: 'tester', sessionId,
          authorizeExternalEdit: authorize }, home,
      ).change([{ path: target, content: 'after' }]);
      // Without the host authorization the record cannot verify.
      const unverified = await rewind.recordCheckpoint({
        sessionId, workspace, turnIndex: 0, checkpointId,
        filePath: target,
      });
      expect(unverified.status).toBe('failed');
      expect(unverified.error).not.toContain(outside);
      // With the same authorization registered, verification passes.
      rewind.setWorkspaceAuthorization(workspace,
        { authorizeExternalEdit: authorize });
      const verified = await rewind.recordCheckpoint({
        sessionId, workspace, turnIndex: 0, checkpointId,
        filePath: target,
      });
      expect(verified.status).toBe('partial');
      const result = await rewind.applyCheckpoint(
        sessionId, workspace, checkpointId);
      expect(result.counts.restored).toBe(1);
      expect(readFileSync(target, 'utf8')).toBe('before');
      // A revoked grant fails explicitly instead of reusing the snapshot.
      granted = false;
      const secondId = await new Checkpoints(
        { cwd: workspace, userId: 'tester', sessionId,
          authorizeExternalEdit: () => true }, home,
      ).change([{ path: target, content: 'again' }]);
      const revoked = await rewind.recordCheckpoint({
        sessionId, workspace, turnIndex: 0, checkpointId: secondId,
        filePath: target,
      });
      expect(revoked.status).not.toBe('captured');
      expect(revoked.error).not.toContain(outside);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });
});
