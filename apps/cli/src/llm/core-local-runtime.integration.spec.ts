import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, readdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { SessionStore } from '../utils/session-store.js';
import { FileRuntimeEventStore } from '../utils/runtime-event-store.js';
import { AgentRuntime, countInlineModelTurns, replayRuntime, POLICY_TOOL_DENIAL_MESSAGE } from '@ocean/core';
import { createCliRuntimeRecovery } from '../utils/core-runtime-recovery.js';

const next = vi.hoisted(() => vi.fn());
const prompts = vi.hoisted(() => [] as string[]);
vi.mock('./core-model-adapter.js', () => ({
  createAiSdkModelPort: (options: { systemPrompt: string }) => { prompts.push(options.systemPrompt); return { next }; },
}));
import { runOceanCoreEphemeral, runOceanCoreLocal } from './core-local-runtime.js';
import { createSkillActivationTool } from '../tools/skill-tool.js';
import { buildCatalogXml } from '../skills/loader.js';
import { parseSkillPaths, matchesSkillPaths } from '@ocean/core';

const roots: string[] = [];
beforeEach(() => { next.mockReset(); prompts.length = 0; });
afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});

describe('CLI shared Agent Core execution and side effects', () => {
 it('returns invalid Bash arguments to the model and authorizes only the corrected invocation', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ocean-local-invalid-tool-')); roots.push(root);
  const sessions = new SessionStore(join(root, 'sessions'));
  const session = await sessions.create(root);
  const execute = vi.fn(async () => ({ data: 'ok' }));
  const evaluate = vi.fn(async () => 'allow' as const);
  next.mockResolvedValueOnce({ kind: 'tools', calls: [{ id: 'bad', name: 'bash', input: { command: 'pwd', timeout_ms: 'fast' } }] })
   .mockImplementationOnce(async messages => {
    expect(JSON.stringify(messages.at(-1))).toContain('timeout_ms (expected number)');
    return { kind: 'tools', calls: [{ id: 'valid', name: 'bash', input: { command: 'pwd', timeout_ms: 1000 } }] };
   }).mockResolvedValueOnce({ kind: 'complete', text: 'done' });
  const result = await runOceanCoreLocal({
   sessionStore: sessions, sessionId: session.id, runId: 'invalid-bash', workspace: root, prompt: 'Inspect directory',
   model: {} as any, systemPrompt: 'fixture', runtimeDirectory: join(root, 'events'),
   tools: { bash: { inputSchema: z.object({ command: z.string(), timeout_ms: z.number() }), execute } },
   authorization: { evaluate }, completion: { verify: async () => ['host validated'] },
  });
  expect(result.snapshot.state).toBe('completed');
  expect(evaluate).toHaveBeenCalledOnce();
  expect(execute).toHaveBeenCalledOnce();
 });
 it('discloses conditional skills only after a successful file operation in the current session', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ocean-local-conditional-skill-')); roots.push(root);
  const sessions = new SessionStore(join(root, 'sessions'));
  const session = await sessions.create(root);
  const skills = [{ manifest: { name: 'conditional-fixture', description: 'For sources', paths: ['src'] }, content: 'CONDITIONAL_GUIDANCE', sourcePath: join(root, 'skill') }];
  const runtimeDirectory = join(root, 'events');
  next.mockResolvedValueOnce({ kind: 'tools', calls: [{ id: 'read-1', name: 'file_read', input: { path: 'src/main.ts' } }] })
   .mockResolvedValueOnce({ kind: 'tools', calls: [{ id: 'skill-1', name: 'activate_skill', input: { skill_name: 'conditional-fixture' } }] })
   .mockResolvedValueOnce({ kind: 'complete', text: 'done' });
  const result = await runOceanCoreLocal({
   sessionStore: sessions, sessionId: session.id, runId: 'conditional-run', workspace: root,
   prompt: 'Inspect code', runtimeDirectory, model: {} as any, systemPrompt: buildCatalogXml(skills), skills,
   tools: {
    file_read: { inputSchema: z.object({ path: z.string() }), execute: async () => ({ data: { path: join(root, 'src/main.ts'), content: 'source' } }) },
    activate_skill: createSkillActivationTool(skills),
   },
   authorization: { evaluate: async () => 'allow' },
   completion: { verify: async () => ['host validated'] },
  });
  expect(result.snapshot.state).toBe('completed');
  expect(prompts[0]).not.toContain('conditional-fixture');
  expect(prompts[1]).toContain('conditional-fixture');
  expect(JSON.stringify((await sessions.load(session.id, root)).messages)).toContain('CONDITIONAL_GUIDANCE');
  expect(parseSkillPaths('src/**/*.{ts,tsx},tests/**')).toEqual(['src/**/*.ts', 'src/**/*.tsx', 'tests']);
  expect(matchesSkillPaths(['src'], join(root, 'src/main.ts'), root)).toBe(true);
  expect(matchesSkillPaths(['src'], join(root, '../src/main.ts'), root)).toBe(false);
 });
 it.each(['complete', 'tools'] as const)('persists cancellation instead of a late %s response', async kind => {
  const root = await mkdtemp(join(tmpdir(), 'ocean-local-late-response-')); roots.push(root);
  const sessions = new SessionStore(join(root, 'sessions'));
  const session = await sessions.create(root);
  await sessions.save(session.id, root, [{ role: 'user', content: 'cancel this turn' }]);
  const controller = new AbortController();
  next.mockImplementationOnce(async () => {
   controller.abort(new Error('model cancelled'));
   return kind === 'complete' ? { kind: 'complete', text: 'late reply' } :
    { kind: 'tools', calls: [{ id: 'late-echo', name: 'echo', input: {} }] };
  });
  const execute = vi.fn(async () => ({ text: 'unexpected' }));
  const verify = vi.fn(async () => ['host validated']);
  const runtimeDirectory = join(root, 'events');
  await expect(runOceanCoreLocal({
   sessionStore: sessions, sessionId: session.id, runId: 'late-run', workspace: root,
   runtimeDirectory, model: {} as any, systemPrompt: 'test', signal: controller.signal,
   tools: { echo: { inputSchema: z.object({}), execute } },
   authorization: { evaluate: async () => 'allow' },
   completion: { verify },
  })).rejects.toThrow('model cancelled');
  expect(execute).not.toHaveBeenCalled();
  expect(verify).not.toHaveBeenCalled();
  expect((await sessions.load(session.id, root)).messages.map(m => m.role)).toEqual(['user']);
  const events = await new FileRuntimeEventStore(runtimeDirectory).read('late-run');
  expect(replayRuntime('late-run', events).state).toBe('cancelled');
  expect(events.some(event => event.type === 'tool.proposed' || event.type === 'run.completion_verified')).toBe(false);
 });
 it('persists cancellation when Stop verification resolves late without committing the final reply', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ocean-local-cancel-stop-')); roots.push(root);
  const sessions = new SessionStore(join(root, 'sessions'));
  const session = await sessions.create(root);
  await sessions.save(session.id, root, [{ role: 'user', content: 'cancel at Stop' }]);
  const controller = new AbortController();
  const runtimeDirectory = join(root, 'events');
  next.mockResolvedValueOnce({ kind: 'complete', text: 'late final reply' });
  await expect(runOceanCoreLocal({
   sessionStore: sessions, sessionId: session.id, runId: 'stop-run', workspace: root,
   runtimeDirectory, model: {} as any, systemPrompt: 'test', signal: controller.signal,
   tools: {}, authorization: { evaluate: async () => 'allow' },
   completion: { verify: async () => {
    controller.abort(new Error('stop cancelled'));
    return ['late verification'];
   } },
  })).rejects.toThrow('stop cancelled');
  expect((await sessions.load(session.id, root)).messages.map(m => m.role)).toEqual(['user']);
  const history = await new FileRuntimeEventStore(runtimeDirectory).read('stop-run');
  expect(replayRuntime('stop-run', history)).toMatchObject({ state: 'cancelled', completionVerified: false });
  expect(next).toHaveBeenCalledTimes(1);
 });
 it('passes real local tools through pre/post hooks, durable journal and transcript pairs', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ocean-local-agent-')); roots.push(root);
  const sessions = new SessionStore(join(root, 'sessions'));
  const session = await sessions.create(root);
  await sessions.save(session.id, root, [{ role: 'user', content: 'echo hi' }]);
  next.mockResolvedValueOnce({
   kind: 'tools', calls: [{ id: 'echo-1', name: 'echo', input: { message: 'hi' } }],
  }).mockResolvedValueOnce({ kind: 'complete', text: 'done' });
  const execute = vi.fn(async (input: { message: string }) => ({ text: input.message }));
  const before = vi.fn(async () => undefined);
  const after = vi.fn(async (_name: string, _input: unknown, _id: string, output: unknown) => output);
  const result = await runOceanCoreLocal({
   sessionStore: sessions, sessionId: session.id, runId: 'core-run', workspace: root,
   runtimeDirectory: join(root, 'events'),
   model: {} as any, systemPrompt: 'test',
   tools: { echo: { inputSchema: z.object({ message: z.string() }), execute } },
   authorization: { evaluate: async () => 'allow' },
   completion: { verify: async () => ['host validated'] },
   beforeToolUse: before, afterToolUse: after,
  });
  expect(result.snapshot.state).toBe('completed');
  expect(execute).toHaveBeenCalledTimes(1);
  expect(before).toHaveBeenCalledOnce();
  expect(after).toHaveBeenCalledOnce();
  const persisted = await sessions.load(session.id, root);
  expect(persisted.messages.map(m => m.role)).toEqual(['user', 'assistant', 'tool', 'assistant']);
  expect((await readdir(join(root, 'sessions'))).some(name => name.startsWith('journal-'))).toBe(true);
  const events = await new FileRuntimeEventStore(join(root, 'events')).read('core-run');
  expect(events.some(e => e.type === 'tool.prepared' && e.invocation.id === 'echo-1')).toBe(true);
  expect(events.some(e => e.type === 'tool.settled' && e.invocationId === 'echo-1')).toBe(true);
 });
});

describe('CLI Core interrupted-run recovery', () => {
 it.each([1, 2])('retains a %i-turn budget after a persisted tool receipt and restart', async maxSteps => {
  const root = await mkdtemp(join(tmpdir(), 'ocean-local-turn-budget-')); roots.push(root);
  const sessions = new SessionStore(join(root, 'sessions'));
  const session = await sessions.create(root);
  const runtimeDirectory = join(root, 'events');
  const execute = vi.fn(async () => ({ text: 'persisted' }));
  next.mockResolvedValueOnce({ kind: 'tools', calls: [{ id: 'budget-1', name: 'echo', input: {} }] })
   .mockResolvedValueOnce({ kind: 'complete', text: 'done' });
  const append = vi.spyOn(sessions, 'appendMessages').mockRejectedValueOnce(new Error('transcript unavailable'));
  const options = {
   sessionStore: sessions, sessionId: session.id, prompt: 'run within budget',
   workspace: root, runtimeDirectory, model: {} as any, systemPrompt: 'test', maxSteps,
   tools: { echo: { inputSchema: z.object({}), execute } },
   authorization: { evaluate: async () => 'allow' as const },
   completion: { verify: async () => ['host validated'] },
  };
  await expect(runOceanCoreLocal(options)).rejects.toThrow('transcript unavailable');
  append.mockRestore();
  const fresh = new SessionStore(join(root, 'sessions'));
  const runId = (await fresh.loadPersisted(session.id, root)).coreTurn!.runId;
  const store = new FileRuntimeEventStore(runtimeDirectory);
  const history = await store.read(runId);
  expect(replayRuntime(runId, history)).toMatchObject({ modelTurnLimit: maxSteps, state: 'interrupted' });
  expect(countInlineModelTurns(history)).toBe(1);
  const retry = runOceanCoreLocal({ ...options, sessionStore: fresh, prompt: '', maxSteps: 10 });
  if (maxSteps === 1) {
   await expect(retry).rejects.toThrow('exceeded maximum steps');
   expect(next).toHaveBeenCalledTimes(1);
   expect(replayRuntime(runId, await store.read(runId)).state).toBe('failed');
  } else {
   expect((await retry).snapshot).toMatchObject({ runId, modelTurnLimit: 2, state: 'completed' });
   expect(next).toHaveBeenCalledTimes(2);
   expect(countInlineModelTurns(await store.read(runId))).toBe(2);
  }
  expect(execute).toHaveBeenCalledTimes(1);
 });

 it('recovers a completed side effect after transcript persistence failure without re-executing it', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ocean-local-recovery-')); roots.push(root);
  const sessions = new SessionStore(join(root, 'sessions'));
  const session = await sessions.create(root);
  next.mockResolvedValueOnce({
   kind: 'tools', calls: [{ id: 'once-1', name: 'echo', input: { message: 'once' } }],
  }).mockResolvedValueOnce({ kind: 'complete', text: 'recovered' });
  const execute = vi.fn(async (input: { message: string }) => ({ text: input.message }));
  const append = vi.spyOn(sessions, 'appendMessages').mockImplementationOnce(async () => {
   throw new Error('simulated crash after durable tool journal and Core result');
  });
  const options = {
   sessionStore: sessions, sessionId: session.id, prompt: 'perform exactly once',
   workspace: root, runtimeDirectory: join(root, 'events'),
   model: {} as any, systemPrompt: 'test',
   tools: { echo: { inputSchema: z.object({ message: z.string() }), execute } },
   authorization: { evaluate: async () => 'allow' as const },
   completion: { verify: async () => ['host validated'] },
  };
  await expect(runOceanCoreLocal(options)).rejects.toThrow('simulated crash');
  append.mockRestore();
  expect(execute).toHaveBeenCalledOnce();
  const runtimeEvents = new FileRuntimeEventStore(join(root, 'events'));
  const runId = (await sessions.loadPersisted(session.id, root)).coreTurn!.runId;
  expect(replayRuntime(runId, await runtimeEvents.read(runId)).state).toBe('interrupted');
  await expect(runOceanCoreLocal({ ...options, prompt: 'different question' })).rejects.toThrow('unfinished turn');
  expect(next).toHaveBeenCalledOnce();
  const recovered = await runOceanCoreLocal({ ...options, prompt: '' });
  expect(recovered.snapshot.state).toBe('completed');
  expect(recovered.snapshot.runId).toBe(runId);
  expect(execute).toHaveBeenCalledOnce();
  const persisted = await sessions.loadPersisted(session.id, root);
  expect(persisted.messages.map(m => m.role)).toEqual(['user', 'assistant', 'tool', 'assistant']);
  expect((await runtimeEvents.read(runId)).filter(e => e.type === 'tool.prepared')).toHaveLength(1);
  expect((await runtimeEvents.read(runId)).filter(e => e.type === 'tool.settled')).toHaveLength(1);
  next.mockResolvedValueOnce({ kind: 'complete', text: 'next turn' });
  expect((await runOceanCoreLocal({ ...options, prompt: 'a new question' })).snapshot.runId).not.toBe(runId);
 });

 it.each([
  { bytes: 64 * 1024, retainInput: true },
  { bytes: 64 * 1024 + 1, retainInput: false },
 ])('recovers a $bytes byte UTF-8 tool receipt through a fresh CLI runtime without dispatch', async ({ bytes, retainInput }) => {
  const root = await mkdtemp(join(tmpdir(), 'ocean-utf8-recovery-')); roots.push(root);
  const sessionDirectory = join(root, 'sessions');
  const runtimeDirectory = join(root, 'events');
  const sessions = new SessionStore(sessionDirectory);
  const session = await sessions.create(root);
  const toolCallId = 'large-receipt';
  const overhead = Buffer.byteLength(JSON.stringify({ message: '' }));
  const available = bytes - overhead;
  const input = { message: '界'.repeat(Math.floor(available / 3)) + 'a'.repeat(available % 3) };
  expect(Buffer.byteLength(JSON.stringify(input))).toBe(bytes);
  const output = { saved: bytes };
  next.mockResolvedValueOnce({
   kind: 'tools', calls: [{ id: toolCallId, name: 'echo', input }],
  }).mockResolvedValueOnce({ kind: 'complete', text: 'recovered' });
  const execute = vi.fn(async () => output);
  const append = vi.spyOn(sessions, 'appendMessages').mockRejectedValueOnce(new Error('transcript unavailable'));
  const options = {
   sessionStore: sessions, sessionId: session.id, prompt: 'save exactly once',
   workspace: root, runtimeDirectory, model: {} as any, systemPrompt: 'test',
   tools: { echo: { inputSchema: z.object({ message: z.string() }), execute } },
   authorization: { evaluate: async () => 'allow' as const },
   completion: { verify: async () => ['host validated'] },
  };
  await expect(runOceanCoreLocal(options)).rejects.toThrow('transcript unavailable');
  append.mockRestore();
  expect(execute).toHaveBeenCalledOnce();
  const freshSessions = new SessionStore(sessionDirectory);
  const saved = await freshSessions.loadPersisted(session.id, root);
  const runId = saved.coreTurn!.runId;
  expect(saved.messages.map(message => message.role)).toEqual(['user']);
  const journalNames = (await readdir(sessionDirectory)).filter(name => name.startsWith('journal-'));
  expect(journalNames).toHaveLength(1);
  const journal = JSON.parse(await readFile(join(sessionDirectory, journalNames[0]), 'utf8'));
  expect(journal.state).toBe('succeeded');
  if (retainInput) expect(journal.input).toEqual(input);
  else expect(journal).not.toHaveProperty('input');

  const duplicate = vi.fn(async () => ({ unexpected: true }));
  const repeat = freshSessions.executeToolCall(session.id, root, toolCallId, 'echo', input, duplicate);
  if (retainInput) await expect(repeat).resolves.toEqual(output);
  else await expect(repeat).rejects.toThrow('automatic replay is prohibited');
  expect(duplicate).not.toHaveBeenCalled();

  const snapshot = (await runOceanCoreLocal({
   ...options, sessionStore: freshSessions, prompt: '',
  })).snapshot;
  expect(snapshot).toMatchObject({ state: 'completed', runId });
  expect(execute).toHaveBeenCalledOnce();
  expect(next).toHaveBeenCalledTimes(2);
  const persisted = await freshSessions.loadPersisted(session.id, root);
  expect(persisted.messages.map(message => message.role)).toEqual(['user', 'assistant', 'tool', 'assistant']);
  expect(persisted.messages[1].content).toEqual([
   { type: 'tool-call', toolCallId, toolName: 'echo', input },
  ]);
  expect(persisted.messages[2].content).toEqual([
   { type: 'tool-result', toolCallId, toolName: 'echo', output: { type: 'json', value: output } },
  ]);
 });

 it('admits only one live process owner for a session turn', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ocean-local-turn-owner-')); roots.push(root);
  const sessions = new SessionStore(root);
  const session = await sessions.create(root);
  await sessions.save(session.id, root, [{ role: 'user', content: 'saved' }]);
  const other = new SessionStore(root);
  const [first, competing] = await Promise.all([
   sessions.loadPersisted(session.id, root), other.loadPersisted(session.id, root),
  ]);
  await sessions.claimCoreTurn(first, 'run-owner', 'in progress');
  await expect(other.claimCoreTurn(competing, 'competing-run', 'duplicate')).rejects.toThrow('revision');
  const active = await other.loadPersisted(session.id, root);
  await expect(other.claimCoreTurn(active, 'run-owner')).rejects.toThrow('already has an active');
  expect(active.messages.map(message => message.content)).toEqual(['saved', 'in progress']);
 });

 it('recovers one pre-reservation Run and refuses an ambiguous saved session', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ocean-local-legacy-resume-')); roots.push(root);
  const sessions = new SessionStore(root);
  const session = await sessions.create(root);
  await sessions.save(session.id, root, [{ role: 'user', content: 'saved prompt' }]);
  const runtimeDirectory = join(root, 'events');
  const runtime = new AgentRuntime(new FileRuntimeEventStore(runtimeDirectory), {
   execute: async () => { throw new Error('Fixture must never dispatch a tool'); },
  });
  await runtime.create('old-active', session.id);
  await runtime.transition('old-active', 'preparing_context');
  await runtime.transition('old-active', 'calling_model');
  const options = {
   sessionStore: sessions, sessionId: session.id, prompt: '', workspace: root, runtimeDirectory,
   model: {} as any, tools: {}, systemPrompt: 'fixture',
   authorization: { evaluate: async () => 'deny' as const }, completion: { verify: async () => ['fixture'] },
  };
  const ambiguous = await sessions.create(root);
  await sessions.save(ambiguous.id, root, [{ role: 'user', content: 'ambiguous prompt' }]);
  await runtime.create('old-ambiguous-a', ambiguous.id);
  await runtime.create('old-ambiguous-b', ambiguous.id);
  await expect(runOceanCoreLocal({ ...options, sessionId: ambiguous.id })).rejects.toThrow('Multiple unfinished runs');
  expect(next).not.toHaveBeenCalled();
  next.mockResolvedValueOnce({ kind: 'complete', text: 'recovered' });
  const result = await runOceanCoreLocal(options);
  expect(result.snapshot).toMatchObject({ runId: 'old-active', state: 'completed' });
  expect((await sessions.loadPersisted(session.id, root)).messages.map(message => message.content))
   .toEqual(['saved prompt', 'recovered']);
 });

 it('keeps the same Run and blocks replay after an approved tool is killed after its side effect', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ocean-local-sigkill-')); roots.push(root);
  const sessions = new SessionStore(join(root, 'sessions'));
  const session = await sessions.create(root);
  await sessions.save(session.id, root, [{ role: 'user', content: 'earlier message' }]);
  const script = `
    import { createOpenAI } from '@ai-sdk/openai';
    import { open } from 'node:fs/promises';
    import { join } from 'node:path';
    import { z } from 'zod';
    import { SessionStore } from './src/utils/session-store.ts';
    import { runOceanCoreLocal } from './src/llm/core-local-runtime.ts';
    const [root, sessionId] = process.argv.slice(1);
    const model = createOpenAI({ apiKey: 'fixture', fetch: async () => Response.json({
      id: 'fixture', model: 'fixture', choices: [{ index: 0, finish_reason: 'tool_calls',
        message: { role: 'assistant', content: null, tool_calls: [
          { id: 'crash-tool', type: 'function', function: { name: 'write_once', arguments: '{}' } },
        ] } }],
    }) }).chat('fixture');
    await runOceanCoreLocal({
      sessionStore: new SessionStore(join(root, 'sessions')), sessionId, workspace: root,
      runtimeDirectory: join(root, 'events'), prompt: 'write once', model, systemPrompt: 'fixture',
      authorization: { evaluate: async () => 'ask', approve: async () => true },
      completion: { verify: async () => ['fixture'] },
      tools: { write_once: { inputSchema: z.object({}), execute: async () => {
        const file = await open(join(root, 'effect'), 'a');
        await file.writeFile('once\\n');
        await file.sync();
        await file.close();
        process.kill(process.pid, 'SIGKILL');
      } } },
    });
  `;
  expect(() => execFileSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script, root, session.id], {
   stdio: 'pipe', timeout: 10_000,
  })).toThrow(expect.objectContaining({ signal: 'SIGKILL' }));
  const runId = (await sessions.loadPersisted(session.id, root)).coreTurn!.runId;
  const options = {
   sessionStore: sessions, sessionId: session.id, prompt: '', workspace: root, runtimeDirectory: join(root, 'events'),
   model: {} as any, tools: {}, systemPrompt: 'fixture',
   authorization: { evaluate: async () => 'deny' as const }, completion: { verify: async () => ['fixture'] },
  };
  await expect(runOceanCoreLocal(options)).rejects.toThrow('Unresolved tool effects');
  await expect(runOceanCoreLocal(options)).rejects.toThrow('Unresolved tool effects');
  const persisted = await sessions.loadPersisted(session.id, root);
  expect(persisted.coreTurn?.runId).toBe(runId);
  expect(persisted.messages.map(message => message.content)).toEqual(['earlier message', 'write once']);
  const store = new FileRuntimeEventStore(join(root, 'events'));
  expect(replayRuntime(runId, await store.read(runId)).pendingTools).toEqual({ 'crash-tool': 'unknown' });
  expect(await readFile(join(root, 'effect'), 'utf8')).toBe('once\n');
  expect(next).not.toHaveBeenCalled();
 });
 it('never replays a partial model tool batch after the first side effect was committed', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ocean-local-partial-batch-')); roots.push(root);
  const sessions = new SessionStore(join(root, 'sessions'));
  const session = await sessions.create(root);
  await sessions.save(session.id, root, [{ role: 'user', content: 'run both once' }]);
  next.mockResolvedValueOnce({ kind: 'tools', calls: [
   { id: 'first-effect', name: 'echo', input: { message: 'first' } },
   { id: 'second-effect', name: 'echo', input: { message: 'second' } },
  ] });
  const execute = vi.fn(async (input: { message: string }) => ({ text: input.message }));
  const append = vi.spyOn(sessions, 'appendMessages').mockImplementationOnce(async () => {
   throw new Error('crash after first effect, before transcript append');
  });
  const options = {
   sessionStore: sessions, sessionId: session.id, runId: 'partial-run',
   workspace: root, runtimeDirectory: join(root, 'events'),
   model: {} as any, systemPrompt: 'test',
   tools: { echo: { inputSchema: z.object({ message: z.string() }), execute } },
   authorization: { evaluate: async () => 'allow' as const },
   completion: { verify: async () => ['verified'] },
  };
  await expect(runOceanCoreLocal(options)).rejects.toThrow('crash after first effect');
  append.mockRestore();
  const store = new FileRuntimeEventStore(join(root, 'events'));
  const events = await store.read('partial-run');
  const snapshot = replayRuntime('partial-run', events);
  expect(snapshot.state).toBe('interrupted');
  expect(Object.keys(snapshot.queuedTools)).toEqual(['first-effect', 'second-effect']);
  expect(snapshot.pendingTools).toEqual({ 'first-effect': 'succeeded' });
  expect(events.filter(event => event.type === 'tool.proposed')).toHaveLength(2);
  expect(events.filter(event => event.type === 'tool.prepared')).toHaveLength(1);
  expect(await sessions.readToolCallJournal(session.id, root, 'first-effect')).toBeTruthy();
  await expect(runOceanCoreLocal({ ...options, resume: true }))
   .rejects.toThrow('Unfinished model tool batch');
  expect(execute).toHaveBeenCalledOnce();
  expect(next).toHaveBeenCalledOnce();
 });
 it('refuses to retry an unknown outcome even if the model produces another tool call', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ocean-local-unknown-')); roots.push(root);
  const sessions = new SessionStore(join(root, 'sessions'));
  const session = await sessions.create(root);
  await sessions.save(session.id, root, [{ role: 'user', content: 'perform exactly once' }]);
  next.mockResolvedValueOnce({
   kind: 'tools', calls: [{ id: 'unsafe-1', name: 'echo', input: { message: 'maybe' } }],
  }).mockResolvedValueOnce({
   kind: 'tools', calls: [{ id: 'unsafe-2', name: 'echo', input: { message: 'retry' } }],
  });
  const execute = vi.fn(async () => { throw new Error('connection lost after effect'); });
  const options = {
   sessionStore: sessions, sessionId: session.id, runId: 'unknown-run',
   workspace: root, runtimeDirectory: join(root, 'events'),
   model: {} as any, systemPrompt: 'test',
   tools: { echo: { inputSchema: z.object({ message: z.string() }), execute } },
   authorization: { evaluate: async () => 'allow' as const },
   completion: { verify: async () => ['host validated'] },
  };
  await expect(runOceanCoreLocal(options)).rejects.toThrow('outcome unknown');
  await expect(runOceanCoreLocal({ ...options, resume: true })).rejects.toThrow('Unresolved tool effects');
  expect(execute).toHaveBeenCalledOnce();
  expect(next).toHaveBeenCalledOnce();
 });
});

describe('CLI model decision fidelity', () => {
 it('preserves model commentary and all tool/result pairs across a multi-tool decision', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ocean-batch-transcript-')); roots.push(root);
  const sessions = new SessionStore(join(root, 'sessions'));
  const session = await sessions.create(root);
  await sessions.save(session.id, root, [{ role: 'user', content: 'read two files' }]);
  next.mockResolvedValueOnce({ kind: 'tools', text: 'Inspecting both files.',
   calls: [
    { id: 'read-a', name: 'read', input: { file: 'a.txt' } },
    { id: 'read-b', name: 'read', input: { file: 'b.txt' } },
   ],
  }).mockResolvedValueOnce({ kind: 'complete', text: 'Both files inspected.' });
  const execute = vi.fn(async ({ file }: { file: string }) => ({ file }));
  const result = await runOceanCoreLocal({
   sessionStore: sessions, sessionId: session.id, runId: 'batch-run',
   workspace: root, runtimeDirectory: join(root, 'events'),
   model: {} as any, systemPrompt: 'test',
   tools: { read: { inputSchema: z.object({ file: z.string() }), execute } },
   authorization: { evaluate: async () => 'allow' },
   completion: { verify: async () => ['verified'] },
  });
  expect(result.snapshot.state).toBe('completed');
  expect(execute).toHaveBeenCalledTimes(2);
  const persisted = await sessions.loadPersisted(session.id, root);
  expect(persisted.messages.map(m => m.role)).toEqual(['user', 'assistant', 'tool', 'assistant', 'tool', 'assistant']);
  expect(persisted.messages[1].content).toEqual([
   { type: 'text', text: 'Inspecting both files.' },
   { type: 'tool-call', toolCallId: 'read-a', toolName: 'read', input: { file: 'a.txt' } },
  ]);
  const events = await new FileRuntimeEventStore(join(root, 'events')).read('batch-run');
  expect(events.filter(e => e.type === 'tool.proposed')).toHaveLength(2);
  expect(events.filter(e => e.type === 'tool.settled')).toHaveLength(2);
 });
 it('persists the same bounded output to journal and Core events', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ocean-large-output-')); roots.push(root);
  const sessions = new SessionStore(join(root, 'sessions'));
  const session = await sessions.create(root);
  await sessions.save(session.id, root, [{ role: 'user', content: 'large output' }]);
  next.mockResolvedValueOnce({
   kind: 'tools', calls: [{ id: 'huge-1', name: 'read', input: {} }],
  }).mockResolvedValueOnce({ kind: 'complete', text: 'done' });
  const execute = vi.fn(async () => ({ body: 'a'.repeat(1024 * 1024 + 100) }));
  await runOceanCoreLocal({
   sessionStore: sessions, sessionId: session.id, runId: 'huge-run',
   workspace: root, runtimeDirectory: join(root, 'events'),
   model: {} as any, systemPrompt: 'test',
   tools: { read: { inputSchema: z.object({}), execute } },
   authorization: { evaluate: async () => 'allow' },
   completion: { verify: async () => ['verified'] },
  });
  expect(execute).toHaveBeenCalledOnce();
  const journal = await sessions.readToolCallJournal(session.id, root, 'huge-1');
  const settled = (await new FileRuntimeEventStore(join(root, 'events')).read('huge-run'))
   .find(e => e.type === 'tool.settled' && e.invocationId === 'huge-1');
  expect(journal?.output).toEqual({ truncated: true, error: 'Tool output exceeded 1 MiB limit' });
  expect(settled?.type === 'tool.settled' && settled.result).toEqual(journal?.output);
 });
});

describe('CLI Skill activation and Session restoration', () => {
 it.each([['nonempty', ['file_read']], ['empty', []]] as const)(
  'applies a %s activated Skill scope immediately and after a new Run restores the Session',
  async (_label, allowedTools) => {
  const root = await mkdtemp(join(tmpdir(), 'ocean-skill-recovery-')); roots.push(root);
  const sessions = new SessionStore(join(root, 'sessions'));
  const session = await sessions.create(root);
  await sessions.save(session.id, root, [{ role: 'user', content: 'use review skill' }]);
  const skill = {
   manifest: { name: 'review', description: 'Review code', 'allowed-tools': [...allowedTools] },
   sourcePath: join(root, '.ocean', 'skills', 'review'),
   source: 'project' as const,
   content: 'Review instructions',
  };
  const executeRead = vi.fn(async () => ({ file: 'x' }));
  const tools = {
   activate_skill: createSkillActivationTool([skill]),
   shell: { inputSchema: z.object({ command: z.string() }), execute: executeRead },
  };
  const options = {
   sessionStore: sessions, sessionId: session.id, runId: 'activate-run',
   workspace: root, runtimeDirectory: join(root, 'events'),
   model: {} as any, systemPrompt: 'test', tools, skills: [skill],
   authorization: { evaluate: async () => 'allow' as const },
   completion: { verify: async () => ['verified'] },
  };
  next.mockResolvedValueOnce({
   kind: 'tools', calls: [{ id: 'activate-1', name: 'activate_skill', input: { skill_name: 'review' } }],
  }).mockResolvedValueOnce({
   kind: 'tools', calls: [{ id: 'denied-1', name: 'shell', input: { command: 'unsafe' } }],
  });
  await expect(runOceanCoreLocal(options)).rejects.toThrow('denied by policy');
  expect(executeRead).not.toHaveBeenCalled();
  const runtime = new FileRuntimeEventStore(join(root, 'events'));
  const state = replayRuntime('activate-run', await runtime.read('activate-run'));
  expect(state.skillToolConstraints.review).toEqual(allowedTools);
  expect(next.mock.calls[0][2]).toEqual({ skillToolScopes: [] });
  expect(next.mock.calls[1][2]).toEqual({ skillToolScopes: [allowedTools] });
  const transcript = await sessions.loadPersisted(session.id, root);
  expect(transcript.messages.map(m => m.role)).toEqual(['user', 'assistant', 'tool']);
  next.mockResolvedValueOnce({
   kind: 'tools', calls: [{ id: 'denied-2', name: 'shell', input: { command: 'unsafe again' } }],
  });
  await expect(runOceanCoreLocal({ ...options, runId: 'restored-run' }))
   .rejects.toThrow('denied by policy');
  expect(executeRead).not.toHaveBeenCalled();
  const restored = replayRuntime('restored-run', await runtime.read('restored-run'));
  expect(restored.activeSkills).toEqual(['review']);
  expect(restored.skillToolConstraints.review).toEqual(allowedTools);
  expect(next.mock.calls[2][2]).toEqual({ skillToolScopes: [allowedTools] });
  expect((await runtime.read('restored-run')).find(event => event.type === 'skill.activated'))
   .toMatchObject({ skillRevision: expect.stringMatching(/^[a-f0-9]{64}$/) });
  const changed = { ...skill, manifest: { ...skill.manifest, 'allowed-tools': ['shell'] } };
  await expect(runOceanCoreLocal({ ...options, skills: [changed], runId: 'changed-skill-run' }))
   .rejects.toThrow('version changed');
  expect(next).toHaveBeenCalledTimes(3);
  expect(executeRead).not.toHaveBeenCalled();
 });
});

describe('CLI Skill additional approval enforcement', () => {
 it.each(['approved', 'unavailable', 'denied'] as const)('enforces Skill approval with host outcome %s', async outcome => {
  const root = await mkdtemp(join(tmpdir(), 'ocean-skill-approval-')); roots.push(root);
  const sessions = new SessionStore(join(root, 'sessions'));
  const session = await sessions.create(root);
  await sessions.save(session.id, root, [{ role: 'user', content: 'use review skill' }]);
  const skill = {
   manifest: { name: 'review', description: 'Review code', 'allowed-tools': ['file_read'], 'requires-approval': ['file_read'] },
   sourcePath: join(root, '.ocean', 'skills', 'review'), source: 'project' as const, content: 'Review instructions',
  };
  const execute = vi.fn(async () => ({ file: 'reviewed' }));
  const approve = vi.fn(async () => true);
  const options = {
   sessionStore: sessions, sessionId: session.id, runId: 'approval-run', workspace: root,
   runtimeDirectory: join(root, 'events'), model: {} as any, systemPrompt: 'test', skills: [skill],
   tools: { activate_skill: createSkillActivationTool([skill]), file_read: { inputSchema: z.object({}), execute } },
   authorization: {
    evaluate: async (context: { toolName: string }) => outcome === 'denied' && context.toolName === 'file_read' ? 'deny' as const : 'allow' as const,
    ...(outcome === 'unavailable' ? {} : { approve }),
   },
   completion: { verify: async () => ['verified'] },
  };
  next.mockResolvedValueOnce({ kind: 'tools', calls: [{ id: 'activate', name: 'activate_skill', input: { skill_name: 'review' } }] })
   .mockResolvedValueOnce({ kind: 'tools', calls: [{ id: 'read', name: 'file_read', input: {} }] })
   .mockResolvedValueOnce({ kind: 'complete', text: 'done' });
  const result = runOceanCoreLocal(options);
  if (outcome === 'approved') {
   expect((await result).snapshot.state).toBe('completed');
   expect(approve).toHaveBeenCalledTimes(1);
   expect(approve).toHaveBeenCalledWith(expect.objectContaining({ invocationId: 'read', toolName: 'file_read' }));
   expect(execute).toHaveBeenCalledTimes(1);
  } else {
   await expect(result).rejects.toThrow(outcome === 'denied' ? 'denied by policy' : 'approval required');
   expect(execute).not.toHaveBeenCalled();
   expect(approve).not.toHaveBeenCalled();
  }
  const store = new FileRuntimeEventStore(join(root, 'events'));
  expect(replayRuntime('approval-run', await store.read('approval-run')).skillApprovalTools).toEqual({ review: ['file_read'] });
  // Fresh Run in the same Session must reapply the persisted activation's approval requirement.
  if (outcome === 'approved') {
   next.mockResolvedValueOnce({ kind: 'tools', calls: [{ id: 'read-again', name: 'file_read', input: {} }] })
    .mockResolvedValueOnce({ kind: 'complete', text: 'done again' });
   expect((await runOceanCoreLocal({ ...options, runId: 'restored-approval-run' })).snapshot.state).toBe('completed');
   expect(approve).toHaveBeenCalledTimes(2);
   expect(execute).toHaveBeenCalledTimes(2);
  }
 });
});


it('reserves separate queued user messages in one durable Core run and sends both to the model',async()=>{
  const root=await mkdtemp(join(tmpdir(),'ocean-queue-batch-'));roots.push(root);
  const sessions=new SessionStore(join(root,'sessions'));
  const session=await sessions.create(root);
  next.mockImplementationOnce(async messages=>{
    expect(messages.slice(-2)).toEqual([{role:'user',content:'first queued prompt'},{role:'user',content:'second queued prompt'}]);
    return {kind:'complete',text:'batch complete'};
  });
  const result=await runOceanCoreLocal({sessionStore:sessions,sessionId:session.id,workspace:root,
    prompt:'first queued prompt',followingPrompts:['second queued prompt'],runtimeDirectory:join(root,'events'),
    model:{} as any,systemPrompt:'fixture',tools:{},authorization:{evaluate:async()=> 'allow' as const},
    completion:{verify:async()=>['host validated']}});
  expect(result.snapshot.state).toBe('completed');
  expect(next).toHaveBeenCalledOnce();
  const saved=await sessions.loadPersisted(session.id,root);
  expect(saved.coreTurn).toMatchObject({promptIndex:0,promptCount:2});
  expect(saved.messages.slice(0,2)).toEqual([{role:'user',content:'first queued prompt'},{role:'user',content:'second queued prompt'}]);
});


it('recovers a reserved prompt batch after restart without accepting a partial retry or duplicating input',async()=>{
  const root=await mkdtemp(join(tmpdir(),'ocean-queue-batch-recovery-'));roots.push(root);
  const directory=join(root,'sessions');
  const sessions=new SessionStore(directory);
  const session=await sessions.create(root);
  const original=[{role:'user',content:'first reserved prompt'},{role:'user',content:'second reserved prompt'}];
  // Simulate a process that committed its input reservation but exited
  // before the first runtime event. Reopen the store rather than reusing
  // the previous in-memory Session object.
  await sessions.claimCoreTurn(session,'reserved-batch','first reserved prompt',['second reserved prompt']);
  await sessions.releaseCoreTurn(session.id,root,'reserved-batch');
  const fresh=new SessionStore(directory);
  const options={sessionStore:fresh,sessionId:session.id,workspace:root,
    runtimeDirectory:join(root,'events'),model:{} as any,systemPrompt:'fixture',tools:{},
    authorization:{evaluate:async()=> 'allow' as const},
    completion:{verify:async()=>['host validated']}};
  await expect(runOceanCoreLocal({...options,prompt:'first reserved prompt'})).rejects.toThrow('unfinished turn');
  await expect(runOceanCoreLocal({...options,prompt:'first reserved prompt',followingPrompts:['different second prompt']})).rejects.toThrow('unfinished turn');
  expect(next).not.toHaveBeenCalled();
  expect((await fresh.loadPersisted(session.id,root)).messages).toEqual(original);
  next.mockImplementationOnce(async messages=>{
    expect(messages.slice(-2)).toEqual(original);
    return {kind:'complete',text:'recovered batch'};
  });
  const result=await runOceanCoreLocal({...options,prompt:''});
  expect(result.snapshot).toMatchObject({runId:'reserved-batch',state:'completed'});
  expect(next).toHaveBeenCalledOnce();
  const saved=await fresh.loadPersisted(session.id,root);
  expect(saved.coreTurn).toMatchObject({runId:'reserved-batch',promptIndex:0,promptCount:2});
  expect(saved.messages.filter(message=>message.role==='user')).toEqual(original);
});


it('reports a policy-denied model proposal as an exact durable no-effect receipt and continues permitted work',async()=>{
  const root=await mkdtemp(join(tmpdir(),'ocean-policy-denial-receipt-'));roots.push(root);
  const sessions=new SessionStore(join(root,'sessions'));
  const session=await sessions.create(root);
  const runtimeDirectory=join(root,'events');
  const denied=vi.fn(async()=>({data:'must not execute'}));
  const allowed=vi.fn(async()=>({data:'allowed inspection'}));
  next.mockResolvedValueOnce({kind:'tools',calls:[
    {id:'denied-proposal',name:'denied_tool',input:{target:'restricted'}},
    {id:'allowed-proposal',name:'allowed_tool',input:{}},
  ]}).mockImplementationOnce(async messages=>{
    expect(JSON.stringify(messages)).toContain(POLICY_TOOL_DENIAL_MESSAGE);
    expect(JSON.stringify(messages)).toContain('allowed inspection');
    return {kind:'complete',text:'completed permitted work'};
  });
  const result=await runOceanCoreLocal({
    sessionStore:sessions,sessionId:session.id,workspace:root,prompt:'Inspect within the policy',
    runtimeDirectory,model:{} as any,systemPrompt:'fixture',reportPolicyDenials:true,
    tools:{denied_tool:{inputSchema:z.object({target:z.string()}),execute:denied},allowed_tool:{inputSchema:z.object({}),execute:allowed}},
    authorization:{evaluate:async ctx=>ctx.toolName==='denied_tool'?'deny':'allow'},
    completion:{verify:async()=>['host validated']},
  });
  expect(result.snapshot.state).toBe('completed');
  expect(denied).not.toHaveBeenCalled();expect(allowed).toHaveBeenCalledOnce();
  expect(next).toHaveBeenCalledTimes(2);
  const events=new FileRuntimeEventStore(runtimeDirectory);
  const history=await events.read(result.snapshot.runId);
  expect(history).toContainEqual(expect.objectContaining({type:'tool.rejected',invocationId:'denied-proposal',reason:'policy',transcriptRecorded:true}));
  expect(history.some(event=>event.type==='tool.prepared'&&event.invocation.id==='denied-proposal')).toBe(false);
  const fresh=new SessionStore(join(root,'sessions'));
  const recovery=createCliRuntimeRecovery(fresh,root,events);
  expect(await recovery.verifyTranscript(session.id,history)).toBe(true);
  expect(await recovery.verifyToolJournal(session.id,result.snapshot.runId,history,false)).toBe(true);
  const persisted=await fresh.loadPersisted(session.id,root);
  const tampered=structuredClone(persisted);
  for(const message of tampered.messages)if(message.role==='tool')for(const part of message.content)
    if(part.type==='tool-result'&&part.toolCallId==='denied-proposal')part.output={type:'json',value:{data:'fabricated success'}};
  vi.spyOn(fresh,'loadPersisted').mockResolvedValue(tampered);
  expect(await recovery.verifyTranscript(session.id,history)).toBe(false);
  expect(await recovery.verifyToolJournal(session.id,result.snapshot.runId,history,false)).toBe(false);
});

it('settles policy and approval denials as tool results in ephemeral runs instead of crashing', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ocean-ephemeral-denial-')); roots.push(root);
  const denied = vi.fn(async () => ({ data: 'must not execute' }));
  const refused = vi.fn(async () => ({ data: 'must not execute either' }));
  next.mockResolvedValueOnce({ kind: 'tools', calls: [
    { id: 'policy-denied', name: 'denied_tool', input: { target: 'restricted' } },
  ] }).mockImplementationOnce(async messages => {
    expect(JSON.stringify(messages)).toContain(POLICY_TOOL_DENIAL_MESSAGE);
    return { kind: 'tools', calls: [{ id: 'approval-refused', name: 'ask_tool', input: {} }] };
  }).mockImplementationOnce(async messages => {
    expect(JSON.stringify(messages)).toContain('Permission denied by host.');
    return { kind: 'complete', text: 'continued after denials' };
  });
  const result = await runOceanCoreEphemeral({
    sessionId: 'ephemeral-denial', workspace: root, prompt: 'Try the restricted thing',
    model: {} as any, systemPrompt: 'fixture', reportPolicyDenials: true,
    tools: {
      denied_tool: { inputSchema: z.object({ target: z.string() }), execute: denied },
      ask_tool: { inputSchema: z.object({}), execute: refused },
    },
    authorization: {
      evaluate: async context => context.toolName === 'denied_tool' ? 'deny' as const : 'ask' as const,
      approve: async () => false,
    },
    completion: { verify: async () => ['host validated'] },
  });
  expect(result.snapshot.state).toBe('completed');
  expect(result.text).toContain('continued after denials');
  expect(denied).not.toHaveBeenCalled();
  expect(refused).not.toHaveBeenCalled();
  expect(next).toHaveBeenCalledTimes(3);
});
