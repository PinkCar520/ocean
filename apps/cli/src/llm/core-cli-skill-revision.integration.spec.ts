import { cliTestArgs } from './cliTestArgs.js';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it } from 'vitest';
import { SessionStore } from '../utils/session-store.js';

it.each(['unchanged', 'revised'] as const)('recovers an interrupted CLI Run with %s Skill guidance only when its revision matches', async scenario => {
  const root = await mkdtemp(join(tmpdir(), 'ocean-guidance-resume-'));
  const home = join(root, 'home'), workspace = join(root, 'workspace');
  const catalog = join(workspace, '.ocean', 'skills', 'guide-fixture');
  const path = join(catalog, 'SKILL.md');
  const oldBody = 'GUIDANCE_ORIGINAL_PRIVATE_FIXTURE';
  const newBody = 'GUIDANCE_REVISED_PRIVATE_FIXTURE';


  const records: Array<{ messages: readonly unknown[]; active: boolean }> = [];
  let hold = true;
  const server = createServer(async (req, res) => {
    try {
      if (req.url !== '/v1/chat/completions' || req.method !== 'POST') return res.writeHead(404).end();
      let raw = '';
      for await (const chunk of req) raw += chunk;
      const { model, messages } = JSON.parse(raw);
      const active = messages.some((m: { role: string; tool_call_id?: string }) => m.role === 'tool' && m.tool_call_id === 'activate-guide');
      const textOnly = messages.some((m: { role: string; content?: string }) =>
        m.role === 'user' && m.content === 'Continue an old plain conversation.');
      records.push({ messages, active });
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      if (active && hold) {
        hold = false;
        res.flushHeaders();
        return;
      }
      const parts = active || textOnly ? { role: 'assistant', content: 'GUIDANCE_OK' } : {
        role: 'assistant', tool_calls: [{ index: 0, id: 'activate-guide', type: 'function',
          function: { name: 'activate_skill', arguments: '{"skill_name":"guide-fixture"}' } }],
      };
      const event = (delta: object, finish_reason: string | null) => 'data: ' + JSON.stringify({ id: 'fixture', model, created: 1,
        object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason }] }) + '\n\n';
      res.end(event(parts, null) + event({}, active || textOnly ? 'stop' : 'tool_calls') + 'data: [DONE]\n\n');
    } catch { res.destroy(); }
  });
  server.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    await mkdir(home);
    await mkdir(catalog, { recursive: true });
    const write = (body: string) => writeFile(path, ['---', 'name: guide-fixture', 'description: Stable fixture metadata', '---', body].join('\n'));
    await write(oldBody);
    const env = { ...process.env, HOME: home, USERPROFILE: home, OCEAN_AGENT_CORE: '',
      DEFAULT_AI_PROVIDER: 'local', LOCAL_API_KEY: 'fixture', OCEAN_API_KEY: 'fixture',
      OCEAN_GATEWAY_URL: 'http://127.0.0.1:1', LOCAL_MODEL: 'fixture',
      LOCAL_BASE_URL: 'http://127.0.0.1:' + address.port + '/v1' };
    const invoke = (...input: string[]) => {
      const child = spawn(process.execPath, [...cliTestArgs(), '-p', '--workspace', workspace, '--model', 'fixture', '--user', 'fixture',
        '--tools', 'activate_skill', '--setting-sources', '', ...input], { cwd: workspace, env, stdio: ['ignore', 'pipe', 'pipe'] });
      const out: Buffer[] = [], errs: Buffer[] = [];
      child.stdout.on('data', c => out.push(c));
      child.stderr.on('data', c => errs.push(c));
      const timeout = setTimeout(() => child.kill('SIGKILL'), 12000);
      const done = once(child, 'exit').then(([code, signal]) => {
        clearTimeout(timeout);
        return { code, signal, output: Buffer.concat(out).toString(), errors: Buffer.concat(errs).toString() };
      });
      return { child, done };
    };
    const current = invoke('--output-format', 'stream-json', 'Activate the guidance fixture.');
    const deadline = Date.now() + 10000;
    while (records.length < 2 && current.child.exitCode === null && Date.now() < deadline) await new Promise(r => setTimeout(r, 20));
    assert.equal(records.length, 2);
    assert.equal(current.child.kill('SIGKILL'), true);
    const killed = await current.done;
    assert.equal(killed.signal, 'SIGKILL');
    const sessionId = killed.output.trim().split('\n').map(line => JSON.parse(line)).find(event => event.type === 'session')?.sessionId;
    assert.equal(typeof sessionId, 'string');
    const read = async () => JSON.parse(await readFile(join(home, '.ocean', 'sessions', sessionId + '.json'), 'utf8'));
    const runId = (await read()).coreTurn.runId;
    assert.ok(JSON.stringify(records[1]).includes(oldBody));
    if (scenario === 'unchanged') {
      const resumed = await invoke('--output-format', 'json', '--resume', sessionId).done;
      assert.equal(resumed.code, 0, resumed.errors);
      assert.equal(JSON.parse(resumed.output).sessionId, sessionId);
      assert.equal((await read()).coreTurn.runId, runId);
      assert.equal(records.length, 3);
      assert.equal(records[2].active, true);
      assert.ok(JSON.stringify(records[2]).includes(oldBody));
      assert.ok(!JSON.stringify(records[2]).includes(newBody));
      return;
    }
    await write(newBody);
    const resume = await invoke('--output-format', 'json', '--resume', sessionId).done;
    assert.equal(resume.code, 1, resume.errors);
    const outcome = JSON.parse(resume.output);
    assert.equal(outcome.status, 'failed');
    assert.equal(outcome.sessionId, sessionId);
    assert.match(outcome.error, /Previously activated Skill version changed; start a new session/);
    assert.equal((await read()).coreTurn.runId, runId);
    assert.equal(records.length, 2, 'Changed Skill guidance must not reach the model on recovery');
    assert.ok(!JSON.stringify(records).includes(newBody));
    const fresh = await invoke('--output-format', 'json', 'Activate the guidance in a new session.').done;
    assert.equal(fresh.code, 0, fresh.errors);
    const freshSessionId = JSON.parse(fresh.output).sessionId;
    assert.notEqual(freshSessionId, sessionId);
    assert.equal(records.length, 4);
    assert.ok(JSON.stringify(records[3]).includes(newBody));
    assert.ok(!JSON.stringify(records[3]).includes(oldBody));

    // Construct old-format archives from this run's synthetic data, without
    // carrying over a modern Run identity or real user history.
    const sessionDir = join(home, '.ocean', 'sessions');
    const archived = await new SessionStore(sessionDir).loadPersisted(freshSessionId, workspace);
    delete archived.coreTurn; delete archived.transcript; delete archived.messageChain;
    // The historical format has no revision evidence inside tool receipts either.
    const oldFormat = JSON.parse(JSON.stringify(archived), (key, value) => key === 'skillRevision' ? undefined : value);
    const fileFor = (id: string) => join(sessionDir, id + '.json');
    const oldActivatedId = randomUUID();
    await writeFile(fileFor(oldActivatedId), JSON.stringify({ ...oldFormat, id: oldActivatedId }));
    const blocked = await invoke('--output-format', 'json', '--resume', oldActivatedId, 'Continue the old activation.').done;
    assert.equal(blocked.code, 1, blocked.errors);
    const blockedResult = JSON.parse(blocked.output);
    assert.equal(blockedResult.sessionId, oldActivatedId);
    assert.match(blockedResult.error, /Previously activated Skill has no version evidence; start a new session/);
    assert.equal(records.length, 4, 'An unversioned legacy activation must not reach the model');

    const oldPlainId = randomUUID();
    await writeFile(fileFor(oldPlainId), JSON.stringify({ ...oldFormat, id: oldPlainId,
      messages: [{ role: 'user', content: 'Old plain prompt.' }, { role: 'assistant', content: 'Old plain result.' }],
    }));
    const plain = await invoke('--output-format', 'json', '--resume', oldPlainId, 'Continue an old plain conversation.').done;
    assert.equal(plain.code, 0, plain.errors);
    assert.equal(JSON.parse(plain.output).sessionId, oldPlainId);
    assert.equal(records.length, 5);
    assert.ok(JSON.stringify(records[4]).includes('Old plain result.'));

  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
}, 35000);
