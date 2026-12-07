import { afterEach, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { countInlineModelTurns, replayRuntime } from '@ocean/core';
import { coreReplyText, readCoreFinalText, SessionStore } from '../utils/session-store.js';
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
  { fault: 'transcript', savedBefore: [], savedAfter: ['retry reply'], modelCalls: 2, debited: 1 },
  { fault: 'Stop feedback transcript', savedBefore: [], savedAfter: ['retry reply'], modelCalls: 2, debited: 1 },
  { fault: 'atomic commit reported failure', savedBefore: ['original reply'], savedAfter: ['original reply'], modelCalls: 1, debited: 1 },
  { fault: 'verification event', savedBefore: ['original reply'], savedAfter: ['original reply'], modelCalls: 1, debited: 1 },
  { fault: 'terminal event', savedBefore: ['original reply'], savedAfter: ['original reply'], modelCalls: 1, debited: 1 },
] as const)('recovers final text exactly once at the $fault write boundary', async scenario => {
  const workspace = await mkdtemp(join(tmpdir(), 'ocean-final-recovery-'));
  try {
    const sessionDirectory = join(workspace, 'sessions');
    const runtimeDirectory = join(workspace, 'events');
    const sessions = new SessionStore(sessionDirectory);
    const session = await sessions.create(workspace);
    const events = new FileRuntimeEventStore(runtimeDirectory);
    const isFeedback = scenario.fault === 'Stop feedback transcript';
    const options = {
      sessionStore: sessions, sessionId: session.id, workspace, runtimeDirectory,
      prompt: 'Return a final text reply.', maxSteps: 1, model: {} as any,
      systemPrompt: 'Fixture.', tools: {},
      authorization: { evaluate: async () => 'deny' as const },
      completion: {
        verify: async (_messages: readonly unknown[], text: string) =>
          isFeedback && text === 'original reply' ? [] : ['fixture verified'],
        onIncomplete: async () => ({ role: 'user' as const, content: 'Fixture Stop feedback.' }),
      },
    };
    const fault = new Error('fixture write failure: ' + scenario.fault);
    const originalAppend = sessions.appendMessages.bind(sessions);
    const append = scenario.fault === 'transcript' || isFeedback
      ? vi.spyOn(sessions, 'appendMessages').mockRejectedValueOnce(fault)
      : scenario.fault === 'atomic commit reported failure'
        ? vi.spyOn(sessions, 'appendMessages').mockImplementationOnce(async (...input) => {
          await originalAppend(...input);
          throw fault;
        })
        : (() => {
        const original = FileRuntimeEventStore.prototype.append;
        return vi.spyOn(FileRuntimeEventStore.prototype, 'append').mockImplementation(function (this: FileRuntimeEventStore, id, revision, batch) {
          const shouldFail = batch.some(event => scenario.fault === 'verification event'
            ? event.type === 'run.completion_verified'
            : event.type === 'run.transitioned' && event.to === 'completed');
          if (shouldFail) return Promise.reject(fault);
          return original.call(this, id, revision, batch);
        });
      })();
    next.mockResolvedValueOnce({ kind: 'complete', text: 'original reply' })
      .mockResolvedValueOnce({ kind: 'complete', text: 'retry reply' });
    await expect(runOceanCoreLocal(options)).rejects.toThrow(fault.message);
    append.mockRestore();

    const resumedSessions = new SessionStore(sessionDirectory);
    const previous = await resumedSessions.loadPersisted(session.id, workspace);
    const runId = previous.coreTurn!.runId;
    const responses = (messages: typeof previous.messages) => messages
      .filter(message => message.role === 'assistant').map(message => message.content);
    expect(responses(previous.messages)).toEqual(scenario.savedBefore);
    const initialEvents = await events.read(runId);
    expect(replayRuntime(runId, initialEvents).completionVerified).toBe(scenario.fault === 'terminal event');
    expect(countInlineModelTurns(initialEvents)).toBe(0);

    await expect(runOceanCoreLocal({ ...options, sessionStore: resumedSessions, prompt: '' }))
      .resolves.toMatchObject({
        text: scenario.savedAfter.at(-1),
        snapshot: { runId, state: 'completed', modelTurnLimit: 1 },
      });
    expect(next).toHaveBeenCalledTimes(scenario.modelCalls);
    expect(countInlineModelTurns(await events.read(runId))).toBe(scenario.debited);
    const saved = await resumedSessions.loadPersisted(session.id, workspace);
    expect(responses(saved.messages)).toEqual(scenario.savedAfter);
    expect(readCoreFinalText(saved, runId)?.text).toBe(scenario.savedAfter.at(-1));
    await expect(runOceanCoreLocal({ ...options, sessionStore: resumedSessions, prompt: '' }))
      .resolves.toMatchObject({ text: scenario.savedAfter.at(-1), snapshot: { runId, state: 'completed' } });
    expect(next).toHaveBeenCalledTimes(scenario.modelCalls);
    expect(countInlineModelTurns(await events.read(runId))).toBe(1);
    if (scenario.fault === 'terminal event') {
      next.mockReset().mockResolvedValueOnce({ kind: 'complete', text: 'new Run reply' });
      const fresh = await runOceanCoreLocal({ ...options, sessionStore: resumedSessions, prompt: 'A separate turn.' });
      expect(fresh.text).toBe('new Run reply');
      expect(fresh.snapshot.runId).not.toBe(runId);
      expect(next).toHaveBeenCalledOnce();
    }
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

it.each(['missing legacy receipt', 'changed content', 'different Run', 'advanced Runtime revision'] as const)(
  'does not infer completion from a final-looking transcript with %s', async damage => {
  const workspace = await mkdtemp(join(tmpdir(), 'ocean-final-recovery-invalid-'));
  try {
    const sessionDirectory = join(workspace, 'sessions');
    const runtimeDirectory = join(workspace, 'events');
    const sessions = new SessionStore(sessionDirectory);
    const session = await sessions.create(workspace);
    const options = {
      sessionStore: sessions, sessionId: session.id, workspace, runtimeDirectory,
      prompt: 'Return a final text reply.', maxSteps: 1, model: {} as any,
      systemPrompt: 'Fixture.', tools: {}, authorization: { evaluate: async () => 'deny' as const },
      completion: { verify: async () => ['fixture verified'] },
    };
    const actual = FileRuntimeEventStore.prototype.append;
    const injected = vi.spyOn(FileRuntimeEventStore.prototype, 'append')
      .mockImplementation(function (this: FileRuntimeEventStore, id, revision, batch) {
        if (batch.some(event => event.type === 'run.completion_verified'))
          return Promise.reject(new Error('fixture verification write failed'));
        return actual.call(this, id, revision, batch);
      });
    next.mockResolvedValueOnce({ kind: 'complete', text: 'original reply' });
    await expect(runOceanCoreLocal(options)).rejects.toThrow('fixture verification write failed');
    injected.mockRestore();

    const file = join(sessionDirectory, session.id + '.json');
    const record = JSON.parse(await readFile(file, 'utf8'));
    const runId = record.coreTurn.runId;
    expect(record.coreTurn.finalText.runId).toBe(runId);
    if (damage === 'missing legacy receipt') delete record.coreTurn.finalText;
    else if (damage === 'changed content') {
      record.messages = (await sessions.loadPersisted(session.id, workspace)).messages;
      delete record.transcript; delete record.messageChain;
      record.messages.at(-1).content = 'different reply with the same message count';
    }
    else if (damage === 'different Run') record.coreTurn.finalText.runId = 'different-run';
    if (damage !== 'advanced Runtime revision') await writeFile(file, JSON.stringify(record));
    const events = new FileRuntimeEventStore(runtimeDirectory);
    const resume = runOceanCoreLocal({ ...options, prompt: '', sessionStore: new SessionStore(sessionDirectory),
      ...(damage === 'advanced Runtime revision' && {
        verifyTranscript: async (_sessionId, _runtimeId, history) => {
          await events.append(runId, history.length, [{
            type: 'run.transitioned', runId, at: new Date().toISOString(),
            from: 'calling_model', to: 'interrupted',
          }]);
          return true;
        },
      }),
    });
    await expect(resume).rejects.toThrow(damage === 'advanced Runtime revision'
      ? 'Runtime revision conflict' : 'manual recovery is required');
    expect(next).toHaveBeenCalledOnce();
    expect(replayRuntime(runId, await events.read(runId)).state).not.toBe('completed');
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

it('recovers the exact final reply and keeps the already-settled tool from executing again', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'ocean-final-after-tool-'));
  try {
    const sessionDirectory = join(workspace, 'sessions');
    const runtimeDirectory = join(workspace, 'events');
    const sessions = new SessionStore(sessionDirectory);
    const session = await sessions.create(workspace);
    const execute = vi.fn(async () => ({ value: 'read-only evidence' }));
    const options = {
      sessionStore: sessions, sessionId: session.id, workspace, runtimeDirectory,
      prompt: 'Read the fixture and answer.', maxSteps: 2, model: {} as any,
      systemPrompt: 'Fixture.', tools: { peek: { inputSchema: z.object({}), execute } },
      authorization: { evaluate: async () => 'allow' as const },
      completion: { verify: async () => ['fixture verified'] },
    };
    const actual = FileRuntimeEventStore.prototype.append;
    const injected = vi.spyOn(FileRuntimeEventStore.prototype, 'append')
      .mockImplementation(function (this: FileRuntimeEventStore, id, revision, batch) {
        if (batch.some(event => event.type === 'run.completion_verified'))
          return Promise.reject(new Error('fixture verification write failed'));
        return actual.call(this, id, revision, batch);
      });
    next.mockResolvedValueOnce({ kind: 'tools', calls: [{ id: 'read-fixture', name: 'peek', input: {} }] })
      .mockResolvedValueOnce({ kind: 'complete', text: 'exact saved reply' });
    await expect(runOceanCoreLocal(options)).rejects.toThrow('fixture verification write failed');
    injected.mockRestore();
    const saved = await sessions.loadPersisted(session.id, workspace);
    const runId = saved.coreTurn!.runId;
    const runtime = new FileRuntimeEventStore(runtimeDirectory);
    const resumed = await runOceanCoreLocal({ ...options, prompt: '', sessionStore: new SessionStore(sessionDirectory) });
    expect(resumed).toMatchObject({ text: 'exact saved reply', snapshot: { runId, state: 'completed' } });
    expect(next).toHaveBeenCalledTimes(2);
    expect(execute).toHaveBeenCalledOnce();
    expect(countInlineModelTurns(await runtime.read(runId))).toBe(2);
    expect(await sessions.readToolCallJournal(session.id, workspace, 'read-fixture'))
      .toMatchObject({ state: 'succeeded', output: { value: 'read-only evidence' } });
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

it.each([1, 2])('charges an accepted Stop continuation within a %i-turn CLI budget', async maxSteps => {
  const workspace = await mkdtemp(join(tmpdir(), 'ocean-stop-feedback-budget-'));
  try {
    const runtimeDirectory = join(workspace, 'events');
    const sessionStore = new SessionStore(join(workspace, 'sessions'));
    const session = await sessionStore.create(workspace);
    next.mockResolvedValueOnce({ kind: 'complete', text: 'draft reply' })
      .mockResolvedValueOnce({ kind: 'complete', text: 'final reply' });
    const result = runOceanCoreLocal({
      sessionStore, sessionId: session.id, workspace, runtimeDirectory,
      prompt: 'Fixture prompt.', maxSteps, model: {} as any, systemPrompt: 'Fixture.', tools: {},
      authorization: { evaluate: async () => 'deny' as const },
      completion: {
        verify: async (_messages: readonly unknown[], text: string) => text === 'draft reply' ? [] : ['verified'],
        onIncomplete: async () => ({ role: 'user', content: 'Fixture Stop feedback.' }),
      },
    });
    if (maxSteps === 1) await expect(result).rejects.toThrow('Agent execution exceeded maximum steps');
    else await expect(result).resolves.toMatchObject({ text: 'final reply' });
    const saved = await sessionStore.loadPersisted(session.id, workspace);
    const history = await new FileRuntimeEventStore(runtimeDirectory).read(saved.coreTurn!.runId);
    expect(replayRuntime(saved.coreTurn!.runId, history))
      .toMatchObject({ modelTurnLimit: maxSteps, state: maxSteps === 1 ? 'failed' : 'completed' });
    expect(countInlineModelTurns(history)).toBe(maxSteps);
    expect(saved.messages.slice(1).map(message => message.content)).toEqual([
      'draft reply', 'Fixture Stop feedback.', ...(maxSteps === 2 ? ['final reply'] : []),
    ]);
    expect(next).toHaveBeenCalledTimes(maxSteps);
    if (maxSteps === 2) expect(next.mock.calls[1][0]).toContainEqual({ role: 'user', content: 'Fixture Stop feedback.' });
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});


it.each(['final receipt', 'Stop feedback receipt'] as const)('recovers structured provider reasoning at the %s without replaying tools', async boundary => {
  const workspace = await mkdtemp(join(tmpdir(), 'ocean-reasoning-recovery-'));
  try {
    const sessions = new SessionStore(join(workspace, 'sessions'));
    const session = await sessions.create(workspace);
    const execute = vi.fn(async () => ({ value: 'evidence' }));
    const options = {
      sessionStore: sessions, sessionId: session.id, workspace, runtimeDirectory: join(workspace, 'events'),
      prompt: 'Inspect and reply.', maxSteps: 4, model: {} as any, systemPrompt: 'Fixture.',
      tools: { peek: { inputSchema: z.object({}), execute } },
      authorization: { evaluate: async () => 'allow' as const },
      completion: {
        verify: async (_messages: readonly unknown[], text: string) => boundary === 'Stop feedback receipt' && text === 'draft' ? [] : ['verified'],
        onIncomplete: async () => ({ role: 'user' as const, content: 'Improve the reply.' }),
      },
    };
    next.mockResolvedValueOnce({ kind: 'tools', calls: [{ id: 'peek', name: 'peek', input: {} }], deepseekReasoning: 'tool continuation' })
      .mockResolvedValueOnce({ kind: 'complete', text: boundary === 'Stop feedback receipt' ? 'draft' : 'final reply', deepseekReasoning: 'opaque reasoning' })
      .mockResolvedValueOnce({ kind: 'complete', text: 'final reply', deepseekReasoning: 'revised reasoning' });
    const original = sessions.appendMessages.bind(sessions);
    const injected = vi.spyOn(sessions, 'appendMessages').mockImplementation(async (...args) => {
      const saved = await original(...args);
      if (boundary === 'final receipt' ? !!args[4] : !!args[5]) throw new Error('fixture post-commit failure');
      return saved;
    });
    await expect(runOceanCoreLocal(options)).rejects.toThrow('fixture post-commit failure');
    injected.mockRestore();
    const persisted = await sessions.loadPersisted(session.id, workspace);
    const runId = persisted.coreTurn!.runId;
    expect(JSON.stringify(persisted.messages)).toContain('opaque reasoning');
    const resumed = await runOceanCoreLocal({ ...options, sessionStore: new SessionStore(join(workspace, 'sessions')), prompt: '' });
    expect(resumed).toMatchObject({ text: 'final reply', snapshot: { runId, state: 'completed' } });
    expect(execute).toHaveBeenCalledOnce();
    expect(next).toHaveBeenCalledTimes(boundary === 'final receipt' ? 2 : 3);
    const saved = await sessions.loadPersisted(session.id, workspace);
    expect(readCoreFinalText(saved, runId)?.text).toBe('final reply');
    expect(coreReplyText(saved.messages.at(-1))).toBe('final reply');
  } finally { await rm(workspace, { recursive: true, force: true }); }
});

it('rejects non-final structured messages rather than weakening the receipt guard', () => {
  expect(coreReplyText({ role: 'assistant', content: [{ type: 'reasoning', text: 'opaque' }] })).toBeUndefined();
  expect(coreReplyText({ role: 'assistant', content: [{ type: 'text', text: 'reply' }, { type: 'tool-call', toolCallId: 'id', toolName: 'peek', input: {} }] })).toBeUndefined();
  expect(coreReplyText({ role: 'assistant', content: [{ type: 'reasoning', text: 'opaque' }, { type: 'text', text: 'visible' }] })).toBe('visible');
});
