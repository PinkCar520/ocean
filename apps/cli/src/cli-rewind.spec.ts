import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import {
  existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Checkpoints } from '@ocean/core/checkpoints';
import {
  beginCliTurnCapture, formatRewindList, parseRewindCommand,
  runCliRewindCommand,
} from './cli-rewind.js';
import { LocalRewind } from './local-rewind.js';
import { SessionStore } from './utils/session-store.js';

describe('CLI /rewind (issue 4)', () => {
  let home: string;
  let workspace: string;
  let store: LocalRewind;
  let sessionStore: SessionStore;
  const sessionId = 'cli-session';

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'ocean-cli-rewind-home-'));
    workspace = mkdtempSync(join(tmpdir(), 'ocean-cli-rewind-ws-'));
    store = new LocalRewind(home, 'tester');
    sessionStore = new SessionStore(join(home, '.ocean', 'sessions'));
  });
  afterEach(() => {
    rmSync(home, { recursive: true, force: true });
    rmSync(workspace, { recursive: true, force: true });
  });

  test('parses turn, mode and confirm; rejects unknown arguments', () => {
    expect(parseRewindCommand('')).toEqual({
      turn: undefined, mode: 'both', confirm: false,
    });
    expect(parseRewindCommand('2')).toEqual({
      turn: 2, mode: 'both', confirm: false,
    });
    expect(parseRewindCommand('2 code confirm')).toEqual({
      turn: 2, mode: 'code', confirm: true,
    });
    expect(parseRewindCommand('1 conversation --yes')).toEqual({
      turn: 1, mode: 'conversation', confirm: true,
    });
    expect(() => parseRewindCommand('banana')).toThrow('Unknown /rewind');
    expect(() => parseRewindCommand('0')).toThrow('start at 1');
  });

  test('list states scope, capture status and shell marks', async () => {
    await store.beginTurn({
      sessionId, workspace, effectiveWorkspace: workspace,
      turnIndex: 0, prompt: 'edit the file',
    });
    await store.markShellUsed({ sessionId, workspace, turnIndex: 0 });
    await store.beginTurn({
      sessionId, workspace, effectiveWorkspace: workspace,
      turnIndex: 1, prompt: 'queued prompt',
      noCheckpointReason: 'Queued mid-turn prompt has no checkpoint.',
    });
    const text = formatRewindList(await store.list(sessionId, workspace));
    expect(text).toContain('1. edit the file');
    expect(text).toContain('shell used — shell changes not tracked');
    expect(text).toContain('No code restore');
    expect(text).toContain('Shell and external changes are not captured');
    expect(text).toContain('newest 100 checkpoints, 30 days');
  });

  test('capture links file-tool checkpoints and warns on failure', async () => {
    writeFileSync(join(workspace, 'a.txt'), 'before');
    const warnings: string[] = [];
    const capture = await beginCliTurnCapture({
      store, sessionId, workspace, turnIndex: 0, prompt: 'edit',
      onWarning: message => warnings.push(message),
    });
    const checkpointId = await new Checkpoints(
      { cwd: workspace, userId: 'tester', sessionId }, home,
    ).change([{ path: 'a.txt', content: 'agent edit' }]);
    capture.onToolCall('file_write', { path: 'a.txt' }, 'call-1');
    capture.onToolResult('file_write', { data: { checkpointId } }, 'call-1');
    capture.onToolCall('bash', { command: 'echo hi' }, 'call-2');
    await capture.finish();
    expect(warnings).toEqual([]);
    const list = await store.list(sessionId, workspace);
    expect(list.turns[0].files).toEqual(['a.txt']);
    expect(list.turns[0].shellUsed).toBe(true);
    expect(list.turns[0].captureStatus).toBe('captured');

    const disabled = new LocalRewind(home, 'tester', { enabled: false });
    await beginCliTurnCapture({
      store: disabled, sessionId, workspace, turnIndex: 1, prompt: 'edit',
      onWarning: message => warnings.push(message),
    });
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('Checkpoint capture failed');
  });

  test('/rewind previews, then confirm restores code and truncates conversation', async () => {
    // Stored conversation: two user turns.
    const draft = sessionStore.createDraft(workspace);
    const id = draft.id;
    await sessionStore.save(id, workspace, [
      { role: 'user', content: 'first' },
      { role: 'assistant', content: 'done one' },
      { role: 'user', content: 'second' },
      { role: 'assistant', content: 'done two' },
    ]);
    writeFileSync(join(workspace, 'a.txt'), 'before');
    for (const [turnIndex, content] of [[0, 'edit one'], [1, 'edit two']] as const) {
      await store.beginTurn({
        sessionId: id, workspace, effectiveWorkspace: workspace,
        turnIndex, prompt: turnIndex === 0 ? 'first' : 'second',
      });
      const checkpointId = await new Checkpoints(
        { cwd: workspace, userId: 'tester', sessionId: id }, home,
      ).change([{ path: 'a.txt', content }]);
      await store.recordCheckpoint({
        sessionId: id, workspace, turnIndex, checkpointId, filePath: 'a.txt',
      });
    }

    const preview = await runCliRewindCommand({
      store, sessionStore, workspace, sessionId: id, args: '2',
    });
    expect(preview.message).toContain('restore: a.txt');
    expect(preview.message).toContain('/rewind 2 both confirm');
    expect(readFileSync(join(workspace, 'a.txt'), 'utf8')).toBe('edit two');

    const applied = await runCliRewindCommand({
      store, sessionStore, workspace, sessionId: id, args: '2 both confirm',
    });
    expect(applied.message).toContain('restored 1, skipped 0, failed 0');
    expect(readFileSync(join(workspace, 'a.txt'), 'utf8')).toBe('edit one');
    expect(applied.session?.messages).toEqual([
      { role: 'user', content: 'first' },
      { role: 'assistant', content: 'done one' },
    ]);
    expect(existsSync(join(workspace, 'a.txt'))).toBe(true);
  });

  test('/rewind code mode leaves the conversation intact', async () => {
    const draft = sessionStore.createDraft(workspace);
    const id = draft.id;
    await sessionStore.save(id, workspace, [
      { role: 'user', content: 'only' },
      { role: 'assistant', content: 'done' },
    ]);
    writeFileSync(join(workspace, 'a.txt'), 'before');
    await store.beginTurn({
      sessionId: id, workspace, effectiveWorkspace: workspace,
      turnIndex: 0, prompt: 'only',
    });
    const checkpointId = await new Checkpoints(
      { cwd: workspace, userId: 'tester', sessionId: id }, home,
    ).change([{ path: 'a.txt', content: 'agent edit' }]);
    await store.recordCheckpoint({
      sessionId: id, workspace, turnIndex: 0, checkpointId, filePath: 'a.txt',
    });

    const applied = await runCliRewindCommand({
      store, sessionStore, workspace, sessionId: id, args: '1 code confirm',
    });
    expect(applied.session).toBeUndefined();
    expect(readFileSync(join(workspace, 'a.txt'), 'utf8')).toBe('before');
    const session = await sessionStore.load(id, workspace);
    expect(session.messages).toHaveLength(2);
  });
});
