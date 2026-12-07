import { afterEach, expect, it, vi } from 'vitest';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { countInlineModelTurns } from '@ocean/core';
import { SessionStore } from '../utils/session-store.js';
import { FileRuntimeEventStore } from '../utils/runtime-event-store.js';

const next = vi.hoisted(() => vi.fn());
vi.mock('./core-model-adapter.js', () => ({
  createAiSdkModelPort: () => ({ next }),
}));
import { runOceanCoreLocal } from './core-local-runtime.js';

afterEach(() => {
  vi.restoreAllMocks();
  next.mockReset();
});

it.each([
  [1, 'before runtime write'], [2, 'before runtime write'],
  [2, 'after runtime write'], [2, 'after transcript write'],
  [2, 'before transcript write'], [2, 'corrupt receipt'], [2, 'corrupt after charge'],
  [2, 'legacy receipt absent'], [2, 'aborted recovery'], [2, 'second recovery write failure'],
  [3, 'settled tool before feedback'], [3, 'settled tool after charge'],
] as const)('restores a %i-turn Stop feedback run (%s)', async (maxSteps, boundary) => {
  const workspace = await mkdtemp(join(tmpdir(), 'ocean-stop-feedback-probe-'));
  try {
    const sessionDirectory = join(workspace, 'sessions');
    const runtimeDirectory = join(workspace, 'events');
    const sessions = new SessionStore(sessionDirectory);
    const session = await sessions.create(workspace);
    const events = new FileRuntimeEventStore(runtimeDirectory);
    const verify = vi.fn(async (_messages: readonly unknown[], text: string) => text === 'draft reply' ? [] : ['fixture verified']);
    const onIncomplete = vi.fn(async () => ({ role: 'user' as const, content: 'Fixture Stop feedback.' }));
    const toolBefore = boundary === 'settled tool before feedback';
    const toolAfter = boundary === 'settled tool after charge';
    const execute = vi.fn(async () => ({ text: 'Fixture tool result.' }));
    const options = {
      sessionStore: sessions, sessionId: session.id, workspace, runtimeDirectory,
      prompt: 'Stop feedback evidence fixture.', maxSteps, model: {} as any,
      systemPrompt: 'Fixture.', tools: toolBefore || toolAfter ? { echo: { inputSchema: z.object({}), execute } } : {},
      authorization: { evaluate: async () => toolBefore || toolAfter ? 'allow' as const : 'deny' as const },
      completion: { verify, onIncomplete },
    };
    const fault = new Error('fixture interrupted after feedback was saved');
    const original = FileRuntimeEventStore.prototype.append;
    const append = vi.spyOn(FileRuntimeEventStore.prototype, 'append').mockImplementation(async function (this: FileRuntimeEventStore, id, revision, batch) {
      const isCharge = batch.some(event => event.type === 'run.transitioned' && event.from === 'calling_model' && event.to === 'persisting_results');
      const afterCharge = boundary === 'after runtime write' || boundary === 'corrupt after charge';
      if (isCharge && !boundary.endsWith('transcript write') && !afterCharge && !toolAfter) throw fault;
      const committed = await original.call(this, id, revision, batch);
      if (isCharge && afterCharge) throw fault;
      return committed;
    });
    const raw = sessions.appendMessages.bind(sessions);
    const transcript = vi.spyOn(sessions, 'appendMessages').mockImplementation(async (...args) => {
      if (args[5] && boundary === 'before transcript write') throw fault;
      if (args[4] && toolAfter) throw fault;
      const saved = await raw(...args);
      if (args[5] && boundary === 'after transcript write') throw fault;
      return saved;
    });
    const toolDecision = { kind: 'tools', calls: [{ id: 'stop-echo', name: 'echo', input: {} }] };
    if (toolBefore) next.mockResolvedValueOnce(toolDecision);
    next.mockResolvedValueOnce({ kind: 'complete', text: 'draft reply' });
    if (toolAfter) next.mockResolvedValueOnce(toolDecision).mockResolvedValueOnce({ kind: 'complete', text: 'not saved' });
    next.mockResolvedValueOnce({ kind: 'complete', text: 'final reply' });
    await expect(runOceanCoreLocal(options)).rejects.toThrow(fault.message);
    append.mockRestore();
    transcript.mockRestore();
    const reopened = new SessionStore(sessionDirectory);
    const persisted = await reopened.loadPersisted(session.id, workspace);
    const runId = persisted.coreTurn!.runId;
    if (boundary === 'before transcript write') {
      expect(persisted.coreTurn!.stopFeedback).toBeUndefined();
      expect(persisted.messages).toHaveLength(1);
      await expect(runOceanCoreLocal({ ...options, sessionStore: reopened, prompt: '' }))
        .resolves.toMatchObject({ text: 'final reply', snapshot: { runId } });
      expect(countInlineModelTurns(await events.read(runId))).toBe(1);
      expect(next).toHaveBeenCalledTimes(2);
      return;
    }
    const index = persisted.coreTurn!.stopFeedback!.messageIndex;
    expect(persisted.messages.slice(index, index + 2).map(message => message.content)).toEqual(['draft reply', 'Fixture Stop feedback.']);
    if (toolAfter) expect(persisted.messages.at(-1)?.role).toBe('tool');
    if (boundary === 'corrupt receipt' || boundary === 'legacy receipt absent' || boundary === 'corrupt after charge') {
      const file = join(sessionDirectory, `${session.id}.json`);
      const saved = JSON.parse(await readFile(file, 'utf8'));
      if (boundary === 'corrupt receipt') saved.coreTurn.stopFeedback.transcriptDigest = '0'.repeat(64);
      else if (boundary === 'corrupt after charge') {
        saved.messages = persisted.messages;
        delete saved.transcript; delete saved.messageChain;
        saved.messages.at(-1).content = 'Altered feedback';
      }
      else delete saved.coreTurn.stopFeedback;
      await writeFile(file, JSON.stringify(saved));
      const resume = runOceanCoreLocal({ ...options, sessionStore: reopened, prompt: '' });
      if (boundary === 'legacy receipt absent') {
        await expect(resume).rejects.toThrow('Previous Stop feedback has no matching Run receipt');
        expect(countInlineModelTurns(await events.read(runId))).toBe(0);
        expect(next).toHaveBeenCalledTimes(1);
      } else {
        await expect(resume).rejects.toThrow('Stop feedback receipt is inconsistent');
        expect(countInlineModelTurns(await events.read(runId))).toBe(boundary === 'corrupt after charge' ? 1 : 0);
        expect(next).toHaveBeenCalledTimes(1);
      }
      return;
    }
    if (boundary === 'aborted recovery') {
      const controller = new AbortController();
      controller.abort();
      await expect(runOceanCoreLocal({ ...options, sessionStore: reopened, prompt: '', signal: controller.signal }))
        .rejects.toMatchObject({ name: 'AbortError' });
      expect(countInlineModelTurns(await events.read(runId))).toBe(0);
      expect(next).toHaveBeenCalledTimes(1);
    }
    if (boundary === 'second recovery write failure') {
      const retry = vi.spyOn(FileRuntimeEventStore.prototype, 'append').mockImplementation(async function (this: FileRuntimeEventStore, id, revision, batch) {
        const result = await original.call(this, id, revision, batch);
        if (batch.some(event => event.type === 'run.transitioned' && event.from === 'calling_model' && event.to === 'persisting_results'))
          throw fault;
        return result;
      });
      await expect(runOceanCoreLocal({ ...options, sessionStore: reopened, prompt: '' })).rejects.toThrow(fault.message);
      retry.mockRestore();
      expect(countInlineModelTurns(await events.read(runId))).toBe(1);
      expect(next).toHaveBeenCalledTimes(1);
      expect(onIncomplete).toHaveBeenCalledTimes(1);
    }
    const resumed = runOceanCoreLocal({ ...options, maxSteps: maxSteps + 1, sessionStore: reopened, prompt: '' });
    if (maxSteps === 1) await expect(resumed).rejects.toThrow('Agent execution exceeded maximum steps');
    else await expect(resumed).resolves.toMatchObject({ text: 'final reply', snapshot: { runId, state: 'completed', modelTurnLimit: maxSteps } });
    expect(next).toHaveBeenCalledTimes(maxSteps + (toolAfter ? 1 : 0));
    expect(execute).toHaveBeenCalledTimes(toolBefore || toolAfter ? 1 : 0);
    expect(onIncomplete).toHaveBeenCalledTimes(1);
    expect(verify.mock.calls.filter(([, text]) => text === 'draft reply')).toHaveLength(1);
    expect(countInlineModelTurns(await events.read(runId))).toBe(maxSteps);
    if (maxSteps === 2) expect(next.mock.calls[1][0]).toContainEqual({ role: 'user', content: 'Fixture Stop feedback.' });
  } finally { await rm(workspace, { recursive: true, force: true }); }
});
