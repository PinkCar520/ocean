import { messagesFromDecision } from '../llm/messages.js';
import { projectToolResultsForModel } from '../llm/messageNormalization.js';
import { it, expect } from 'vitest';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SessionStore } from './session-store.js';
import { toAgentToolSet } from '../tools/index.js';
import { normalizeToolOutput } from '@ocean/core';
import { historyDigest } from '../llm/compaction.js';
import type { ModelMessage } from 'ai';
it('persists identity before execution and refuses unknown replay after recovery', async () => {
 const root = await mkdtemp(join(tmpdir(), 'journal-'));
 try {
  const store = new SessionStore(root); const session = await store.create(root);
  await expect(store.executeToolCall(session.id, root, 'call', 'write', { path: 'x' }, async () => { throw new Error('interrupted'); })).rejects.toThrow('interrupted');
  const recovered = new SessionStore(root);
  await expect(recovered.executeToolCall(session.id, root, 'call', 'write', { path: 'x' }, async () => 'replayed')).rejects.toThrow('unknown');
 } finally { await rm(root, { recursive: true, force: true }); }
});

it('reports an unresolved outcome only for the session that owns the journal', async () => {
 const root = await mkdtemp(join(tmpdir(), 'journal-recovery-notice-'));
 try {
  const store = new SessionStore(root);
  const interrupted = await store.create(root);
  const complete = await store.create(root);
  await store.save(interrupted.id, root, [{ role: 'user', content: 'first' }]);
  await store.save(complete.id, root, [{ role: 'user', content: 'second' }]);
  await expect(store.executeToolCall(interrupted.id, root, 'call', 'write', {}, async () => {
   throw new Error('lost result');
  })).rejects.toThrow('lost result');
  await store.executeToolCall(complete.id, root, 'call', 'write', {}, async () => ({ result: 'settled' }));
  const restarted = new SessionStore(root);
  await expect(restarted.hasUnresolvedToolOutcome(interrupted.id, root)).resolves.toBe(true);
  await expect(restarted.hasUnresolvedToolOutcome(complete.id, root)).resolves.toBe(false);
  await expect(restarted.hasUnresolvedToolOutcome(interrupted.id, join(root, 'other'))).rejects.toThrow('different workspace');
 } finally { await rm(root, { recursive: true, force: true }); }
});

import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { vi } from 'vitest';
it.each(['file_write', 'delegate_task'])('P0: %s process exits after side effect; recovery must not replay', async (name) => {
 const root = await mkdtemp(join(tmpdir(), 'journal-kill-'));
 try {
  const store = new SessionStore(root); const session = await store.create(root);
  // Trigger: exit after the observable effect, before executeToolCall can persist output.
  const script = `import {SessionStore} from './src/utils/session-store.ts'; import {writeFile} from 'node:fs/promises'; await new SessionStore(process.argv[1]).executeToolCall(process.argv[2],process.argv[1],'call',process.argv[3],{},async()=>{await writeFile(process.argv[1]+'/effect','once');process.exit(77)});`;
  try { execFileSync(process.execPath, ['--import','tsx','--input-type=module','-e',script,root,session.id,name]); throw new Error('Expected exit'); }
  catch (error) { expect((error as any).status).toBe(77); }
  // Expected: durable executing identity. Forbidden: a second write/child invocation.
  const replay = vi.fn();
  await expect(new SessionStore(root).executeToolCall(session.id,root,'call',name,{},replay)).rejects.toThrow('unknown');
  expect(replay).not.toHaveBeenCalled();
  // Recovery verification: original effect and complete session remain readable.
  expect(await readFile(join(root,'effect'),'utf8')).toBe('once');
  expect((await store.load(session.id,root)).messages).toEqual([]);
 } finally { await rm(root,{recursive:true,force:true}); }
});

it('refuses replay after a real SIGKILL following an fsynced filesystem side effect', async () => {
 const root = await mkdtemp(join(tmpdir(), 'journal-sigkill-'));
 try {
  const store = new SessionStore(root); const session = await store.create(root);
  const script = `import {SessionStore} from './src/utils/session-store.ts';import {open} from 'node:fs/promises';await new SessionStore(process.argv[1]).executeToolCall(process.argv[2],process.argv[1],'crash','write',{},async()=>{const h=await open(process.argv[1]+'/effect','w');await h.writeFile('once');await h.sync();await h.close();const d=await open(process.argv[1],'r');await d.sync();await d.close();process.kill(process.pid,'SIGKILL');await new Promise(()=>{});});`;
  try { execFileSync(process.execPath, ['--import','tsx','--input-type=module','-e',script,root,session.id]); throw new Error('Expected SIGKILL'); }
  catch (error) { expect((error as any).signal).toBe('SIGKILL'); }
  const replay = vi.fn();
  await expect(new SessionStore(root).executeToolCall(session.id,root,'crash','write',{},replay)).rejects.toThrow('unknown');
  expect(replay).not.toHaveBeenCalled();
  expect(await readFile(join(root,'effect'),'utf8')).toBe('once');
 } finally { await rm(root,{recursive:true,force:true}); }
});


it('persists large text results before normalization and only grants the owning session read access', async () => {
 const root = await realpath(await mkdtemp(join(tmpdir(), 'journal-results-')));
 try {
  const workspace = join(root, 'workspace');
  const storage = join(root, 'sessions');
  await mkdir(workspace);
  const store = new SessionStore(storage);
  const session = await store.create(workspace);
  const other = await store.create(workspace);
  const output = { data: { stdout: 'result line\n'.repeat(100_000), stderr: '' } };
  const result = await store.executeToolCall(session.id, workspace, 'call', 'bash', {}, async () => output, normalizeToolOutput);
  expect(result.data.message).toContain('<persisted-output>');
  const file = result.persistedOutput.filepath as string;
  expect(JSON.parse(await readFile(file, 'utf8'))).toEqual(output);
  const replay = vi.fn();
  const restarted = new SessionStore(storage);
  expect(await restarted.executeToolCall(session.id, workspace, 'call', 'bash', {}, replay, normalizeToolOutput)).toEqual(result);
  expect(replay).not.toHaveBeenCalled();
  const tools = await toAgentToolSet({ cwd: workspace, userId: 'tester', sessionId: session.id }, undefined, [], restarted);
  const otherTools = await toAgentToolSet({ cwd: workspace, userId: 'tester', sessionId: other.id }, undefined, [], restarted);
  expect(await tools.file_read.additionalPermission?.({ path: file })).toBeUndefined();
  expect(await tools.file_read.execute({ path: file, offset: 0, limit: 1 }, {})).toMatchObject({ data: { path: file, content: expect.any(String) } });
  expect(await otherTools.file_read.execute({ path: file, offset: 0, limit: 1 }, {})).toMatchObject({ error: expect.any(String) });
  expect(await tools.file_write.execute({ path: file, content: 'changed' }, {})).toMatchObject({ error: expect.any(String) });
  expect(await tools.file_read.execute({ path: restarted.permissionPath(session.id) }, {})).toMatchObject({ error: expect.any(String) });
  if (process.platform !== 'win32') {
    const alias = join(workspace, 'alias.json');
    await symlink(file, alias);
    expect(await tools.file_read.execute({ path: alias }, {})).toMatchObject({ error: expect.any(String) });
  }
  await mkdir(join(workspace, '.ocean'));
  const settings = join(workspace, '.ocean', 'settings.json');
  await writeFile(settings, JSON.stringify({ deny: ['Read'] }));
  expect(await tools.file_read.execute({ path: file }, {})).toMatchObject({ error: expect.any(String) });
  await writeFile(settings, '{}');
  await writeFile(file, 'corrupted');
  expect(await tools.file_read.execute({ path: file }, {})).toMatchObject({ error: expect.any(String) });
 } finally { await rm(root, { recursive: true, force: true }); }
});

it('preserves small and structured tool results without changing the journal contract', async () => {
 const root = await mkdtemp(join(tmpdir(), 'journal-result-small-'));
 try {
  const store = new SessionStore(root);
  const session = await store.create(root);
  const small = { data: { stdout: 'small' } };
  expect(await store.executeToolCall(session.id, root, 'small', 'bash', {}, async () => small)).toEqual(small);
  const structured = { data: { checkpointId: 'checkpoint', content: 'x'.repeat(60_000) } };
  expect(await store.executeToolCall(session.id, root, 'structured', 'file_edit', {}, async () => structured)).toEqual(structured);
 } finally { await rm(root, { recursive: true, force: true }); }
});


it('projects only a validated session summary and binds its read exemption to the active session', async () => {
 const root = await realpath(await mkdtemp(join(tmpdir(), 'session-memory-')));
 try {
  const workspace = join(root, 'workspace');
  const storage = join(root, 'sessions');
  await mkdir(workspace);
  const store = new SessionStore(storage);
  const session = await store.create(workspace);
  const other = await store.create(workspace);
  const messages: ModelMessage[] = [{ role: 'user', content: 'raw private conversation text' }];
  await store.save(session.id, workspace, messages);
  await store.saveCompaction(session.id, workspace, { covered: 1, digest: historyDigest(messages), summary: 'Accepted task summary' });
  const restarted = new SessionStore(storage);
  const file = restarted.sessionMemoryPath(session.id, workspace);
  if (!file) throw new Error('Missing validated session memory');
  expect(await readFile(file, 'utf8')).toContain('Accepted task summary');
  expect(await readFile(file, 'utf8')).not.toContain('raw private conversation text');
  const tools = await toAgentToolSet({ cwd: workspace, userId: 'tester', sessionId: session.id }, undefined, [], restarted);
  const otherTools = await toAgentToolSet({ cwd: workspace, userId: 'tester', sessionId: other.id }, undefined, [], restarted);
  expect(tools.file_read.description).toContain(file);
  expect(await tools.file_read.additionalPermission?.({ path: file })).toBeUndefined();
  expect(await tools.file_read.execute({ path: file }, {})).toMatchObject({ data: { content: expect.stringContaining('Accepted task summary') } });
  expect(await otherTools.file_read.execute({ path: file }, {})).toMatchObject({ error: expect.any(String) });
  expect(await tools.file_write.execute({ path: file, content: 'changed' }, {})).toMatchObject({ error: expect.any(String) });
  expect(await tools.file_read.execute({ path: restarted.permissionPath(session.id) }, {})).toMatchObject({ error: expect.any(String) });
  await mkdir(join(workspace, '.ocean'));
  const settings = join(workspace, '.ocean', 'settings.json');
  await writeFile(settings, JSON.stringify({ deny: ['Read'] }));
  expect(await tools.file_read.execute({ path: file }, {})).toMatchObject({ error: expect.any(String) });
  await writeFile(settings, '{}');
  if (process.platform !== 'win32') {
    const alias = join(workspace, 'alias.md');
    await symlink(file, alias);
    expect(await tools.file_read.execute({ path: alias }, {})).toMatchObject({ error: expect.any(String) });
  }
  await writeFile(file, 'tampered summary');
  expect(restarted.sessionMemoryPath(session.id, workspace)).toBeUndefined();
  expect(await tools.file_read.execute({ path: file }, {})).toMatchObject({ error: expect.any(String) });
  await restarted.saveCompaction(session.id, workspace, { covered: 1, digest: 'invalid', summary: 'invalid summary' });
  expect(restarted.sessionMemoryPath(session.id, workspace)).toBeUndefined();
 } finally { await rm(root, { recursive: true, force: true }); }
});

it('does not persist text output solely because of presentation size', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'journal-ui-budget-')));
  try {
    const workspace = join(root, 'workspace');
    await mkdir(workspace);
    const store = new SessionStore(join(root, 'sessions'));
    const session = await store.create(workspace);
    const output = { data: { stdout: 'short semantic output', stderr: '' },
      ui: { uiType: 'code_block', props: { output: 'UI-only '.repeat(10000) } } };
    const result = await store.executeToolCall(session.id, workspace, 'ui-only', 'bash', {}, async () => output, normalizeToolOutput);
    expect(result).toEqual(output);
    expect(result.persistedOutput).toBeUndefined();
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('projects the largest settled batch result, preserving the original journal and restart evidence', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'journal-batch-budget-')));
  try {
    const workspace = join(root, 'workspace'), storage = join(root, 'sessions');
    await mkdir(workspace);
    const store = new SessionStore(storage);
    const session = await store.create(workspace);
    const other = await store.create(workspace);
    const calls = Array.from({ length: 9 }, (_, i) => ({ id: 'batch-' + i, name: 'bash', input: {} }));
    const messages: ModelMessage[] = [{ role: 'user', content: 'Inspect project outputs' }];
    const outputs = [];
    for (let i = 0; i < calls.length; i++) {
      const call = calls[i];
      const output = { data: { stdout: 'x'.repeat(i === 8 ? 29000 : 23000), stderr: '' } };
      const receipt = await store.executeToolCall(session.id, workspace, call.id, call.name, {},
        async () => output, normalizeToolOutput);
      expect(receipt.persistedOutput).toBeUndefined();
      outputs.push(output);
      messages.push(...messagesFromDecision({ kind: 'tools', calls: [call] }, receipt,
        { id: 'batch', index: i, size: calls.length }));
    }
    await store.save(session.id, workspace, messages);
    const original = structuredClone(messages);
    const projected = await store.projectToolBatches(session.id, workspace, messages);
    const results = projected.flatMap(message => message.role === 'tool' ? message.content : []);
    const references = results.filter(part => part.type === 'tool-result' && part.output.type === 'json' &&
      (part.output.value as any)?.persistedOutput);
    expect(references).toHaveLength(1);
    const largest = references[0];
    if (largest.type !== 'tool-result' || largest.output.type !== 'json') throw new Error('Missing projected result');
    expect(largest.toolCallId).toBe('batch-8');
    const file = (largest.output.value as any).persistedOutput.filepath;
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual(outputs[8]);
    expect(store.toolResultResource(session.id, workspace, file, file)).toBeDefined();
    expect(store.toolResultResource(other.id, workspace, file, file)).toBeUndefined();
    expect(messages).toEqual(original);
    expect((await store.loadPersisted(session.id, workspace)).messages).toEqual(original);
    expect(JSON.stringify(projectToolResultsForModel(projected).filter(m => m.role === 'tool')).length).toBeLessThan(200000);
    const restarted = new SessionStore(storage);
    expect(await restarted.projectToolBatches(session.id, workspace, (await restarted.loadPersisted(session.id, workspace)).messages)).toEqual(projected);
    const replay = vi.fn();
    expect(await restarted.executeToolCall(session.id, workspace, 'batch-8', 'bash', {}, replay, normalizeToolOutput)).toEqual(outputs[8]);
    expect(replay).not.toHaveBeenCalled();
    await writeFile(file, 'tampered');
    expect(restarted.toolResultResource(session.id, workspace, file, file)).toBeUndefined();
    const grep = await store.executeToolCall(session.id, workspace, 'grep-threshold', 'grep', {},
      async () => ({ data: { matches: ['x'.repeat(21000)] } }), normalizeToolOutput);
    expect(grep.persistedOutput).toBeDefined();
  } finally { await rm(root, { recursive: true, force: true }); }
});
