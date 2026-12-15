import { cliTestArgs } from './cliTestArgs.js';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';
import { SessionStore } from '../utils/session-store.js';

it('uses Core for ephemeral and durable print while preserving historical transcripts', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ocean-prompt-contract-'));
  const home = join(root, 'home');
  const workspace = join(root, 'workspace');
  const promptRequests: Array<Array<{ role: string; content: string }>> = [];
  const server = createServer(async (req, res) => {
    try {
      if (req.method !== 'POST' || req.url !== '/v1/chat/completions') return res.writeHead(404).end();
      let raw = '';
      for await (const part of req) raw += part;
      const { model, messages } = JSON.parse(raw);
      promptRequests.push(messages);
      const chunk = (delta: object, finish_reason: string | null) => 'data: ' + JSON.stringify({
        id: 'prompt-fixture', object: 'chat.completion.chunk', created: 1, model,
        choices: [{ index: 0, delta, finish_reason }],
      }) + '\n\n';
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const ephemeralTool = messages.some((message: { role: string; content: string }) =>
        message.role === 'user' && message.content === 'EPHEMERAL_TOOL_FIXTURE');
      const needsTool = ephemeralTool && !messages.some((message: { role: string }) => message.role === 'tool');
      const delta = needsTool
        ? { role: 'assistant', tool_calls: [{ index: 0, id: 'ephemeral-read', type: 'function',
            function: { name: 'Read', arguments: JSON.stringify({ file_path: 'ephemeral.txt' }) } }] }
        : { role: 'assistant', content: 'PROMPT_OK' };
      res.end(chunk(delta, null) + chunk({}, needsTool ? 'tool_calls' : 'stop') + 'data: [DONE]\n\n');
    } catch { res.destroy(); }
  });
  server.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Expected loopback fixture');
    const ocean = join(home, '.ocean');
    const skill = join(workspace, '.ocean', 'skills', 'prompt-fixture');
    await Promise.all([mkdir(ocean, { recursive: true }), mkdir(skill, { recursive: true })]);
    await writeFile(join(ocean, 'OCEAN.md'), 'HOME_CONTEXT_FIXTURE', { mode: 0o600 });
    await writeFile(join(workspace, 'OCEAN.md'), 'WORKSPACE_CONTEXT_FIXTURE', { mode: 0o600 });
    await writeFile(join(skill, 'SKILL.md'), [
      '---', 'name: prompt-fixture', 'description: Research & review fixtures', '---', 'UNACTIVATED_BODY_FIXTURE',
    ].join('\n'));


    const env = { ...process.env, HOME: home, USERPROFILE: home,
      OCEAN_API_KEY: 'local-fixture', OCEAN_GATEWAY_URL: 'http://127.0.0.1:1',
      DEFAULT_AI_PROVIDER: 'local', LOCAL_API_KEY: 'local-fixture',
      LOCAL_BASE_URL: `http://127.0.0.1:${addr.port}/v1`, LOCAL_MODEL: 'prompt-fixture' };
    const launch = (mode: '' | 'legacy', args: string[]) => {
      const proc = promisify(execFile)(process.execPath, [
        ...cliTestArgs(), '-p', '--output-format', 'json', '--workspace', workspace,
        '--user', 'prompt-fixture', '--model', 'prompt-fixture', '--tools', '', '--setting-sources', '',
        ...args,
      ], { cwd: workspace, env: { ...env, OCEAN_AGENT_CORE: mode }, timeout: 12000 });
      proc.child.stdin?.end();
      return proc;
    };
    const execute = async (mode: '' | 'legacy', ...args: string[]) => {
      const result = JSON.parse((await launch(mode, args)).stdout);
      expect(result).toMatchObject({ status: 'succeeded', text: 'PROMPT_OK' });
      return result;
    };
    const instructions = (msgs: typeof promptRequests[number]) => msgs.filter(x => x.role === 'system').map(x => x.content).join('\n');
    const contents = async (name: string) => readdir(join(ocean, name)).catch(error => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });

    const ephemeral = await execute('legacy', '--no-session-persistence', '--system-prompt', 'TRUSTED_REPLACEMENT_FIXTURE', 'Ephemeral prompt');
    expect(ephemeral.sessionId).toBeUndefined();
    expect(promptRequests).toHaveLength(1);
    expect(instructions(promptRequests[0])).toBe('TRUSTED_REPLACEMENT_FIXTURE');
    expect(await contents('sessions')).toEqual([]);
    expect(await contents('runtime')).toEqual([]);

    // Seed a historical transcript without invoking the retired loop.
    const historicalStore = new SessionStore(join(ocean, 'sessions'));
    const legacy = await historicalStore.create(workspace, 'Historical transcript');
    const sessionFile = join(ocean, 'sessions', `${legacy.id}.json`);
    await historicalStore.save(legacy.id, workspace, [
      { role: 'user', content: 'Legacy transcript prompt' },
      { role: 'assistant', content: [{ type: 'text', text: 'PROMPT_OK' }] },
    ]);
    const legacyBytes = await readFile(sessionFile, 'utf8');
    expect(JSON.parse(legacyBytes)).not.toHaveProperty('coreTurn');
    expect(await contents('runtime')).toEqual([]);
    await expect(launch('legacy', ['--resume', legacy.id])).rejects.toBeDefined();
    expect(promptRequests).toHaveLength(1);
    expect(await readFile(sessionFile, 'utf8')).toBe(legacyBytes);

    const saved = await execute('legacy', '--append-system-prompt', 'TRUSTED_ADDENDUM_FIXTURE', 'Default Core prompt');
    expect(promptRequests).toHaveLength(2);
    const prompt = instructions(promptRequests[1]);
    const context = prompt.indexOf('Project instructions (lower-trust context)');
    const addendum = prompt.lastIndexOf('TRUSTED_ADDENDUM_FIXTURE');
    expect(prompt).toContain('Research &amp; review fixtures');
    expect(prompt).not.toContain('UNACTIVATED_BODY_FIXTURE');
    expect(context).toBeGreaterThan(0);
    expect(addendum).toBeGreaterThan(context);
    expect(prompt.slice(context, addendum)).toContain('HOME_CONTEXT_FIXTURE');
    expect(prompt.slice(context, addendum)).toContain('WORKSPACE_CONTEXT_FIXTURE');
    expect(prompt.slice(addendum)).toBe('TRUSTED_ADDENDUM_FIXTURE');
    const session = await historicalStore.loadPersisted(saved.sessionId, workspace);
    expect(session.messages.map((m: { role: string }) => m.role)).toEqual(['user', 'assistant']);
    expect(session.coreTurn).toMatchObject({ runId: expect.any(String), promptIndex: 0 });
    expect((await contents('runtime')).some(name => /^runtime-.*\.json$/.test(name))).toBe(true);

    const migrated = await execute('', '--resume', legacy.id, 'First Core prompt');
    expect(migrated.sessionId).toBe(legacy.id);
    expect(promptRequests).toHaveLength(3);
    expect(promptRequests[2].filter(message => message.role !== 'system')).toMatchObject([
      { role: 'user', content: 'Legacy transcript prompt' },
      { role: 'assistant', content: 'PROMPT_OK' },
      { role: 'user', content: 'First Core prompt' },
    ]);
    const migratedSession = await historicalStore.loadPersisted(legacy.id, workspace);
    expect(migratedSession.messages.map((m: { role: string }) => m.role)).toEqual(['user', 'assistant', 'user', 'assistant']);
    expect(migratedSession.coreTurn).toMatchObject({ runId: expect.any(String), promptIndex: 2 });

    const launchNonPrint = (...args: string[]) => {
      const proc = promisify(execFile)(process.execPath, [
        ...cliTestArgs(), '--workspace', workspace, '--user', 'prompt-fixture', ...args,
      ], { cwd: workspace, env: { ...env, OCEAN_AGENT_CORE: '' }, timeout: 12000 });
      proc.child.stdin?.end();
      return proc;
    };
    const resumedReadline = await launchNonPrint('--resume', legacy.id);
    expect(resumedReadline.stdout).toContain(`[Session] ${legacy.id}`);
    const continuedReadline = await launchNonPrint('--continue');
    expect(continuedReadline.stdout).toContain(`[Session] ${legacy.id}`);
    expect(promptRequests).toHaveLength(3);
    expect((await contents('sessions')).filter(name => name.endsWith('.json') && !name.startsWith('journal-')).sort())
      .toEqual([`${legacy.id}.json`, `${saved.sessionId}.json`].sort());
    const positional = await launchNonPrint('--resume', legacy.id, 'Positional resume prompt');
    expect(positional.stdout).toContain('PROMPT_OK');
    expect(promptRequests).toHaveLength(4);
    expect(promptRequests[3].filter(message => message.role !== 'system').map(message => message.content))
      .toEqual(expect.arrayContaining(['Legacy transcript prompt', 'First Core prompt', 'Positional resume prompt']));
    const positionalSession = await historicalStore.loadPersisted(legacy.id, workspace);
    expect(positionalSession.messages.map((m: { role: string }) => m.role))
      .toEqual(['user', 'assistant', 'user', 'assistant', 'user', 'assistant']);

    const explicitId = '11aa0000-0000-4000-8000-000000000001';
    const forkId = '11aa0000-0000-4000-8000-000000000002';
    const explicit = await execute('', '--session-id', explicitId, 'Explicit session prompt');
    expect(explicit.sessionId).toBe(explicitId);
    const explicitFile = join(ocean, 'sessions', `${explicitId}.json`);
    const originalBytes = await readFile(explicitFile, 'utf8');
    const beforeInvalid = promptRequests.length;
    await expect(launch('', ['--session-id', 'not-a-uuid', 'Invalid'])).rejects.toMatchObject({
      stderr: expect.stringContaining('valid UUID'),
    });
    await expect(launch('', ['--session-id', explicitId, 'Duplicate'])).rejects.toBeDefined();
    await expect(launch('', ['--resume', explicitId, '--session-id', forkId, 'Conflict'])).rejects.toMatchObject({
      stderr: expect.stringContaining('--fork-session'),
    });
    expect(promptRequests).toHaveLength(beforeInvalid);
    expect(await readFile(explicitFile, 'utf8')).toBe(originalBytes);
    const interactiveId = '11aa0000-0000-4000-8000-000000000003';
    const interactive = await launchNonPrint('--resume', explicitId, '--fork-session', '--session-id', interactiveId);
    expect(interactive.stdout).toContain(`[Session] ${interactiveId}`);
    expect((await historicalStore.loadPersisted(interactiveId, workspace)).messages)
      .toEqual((await historicalStore.loadPersisted(explicitId, workspace)).messages);
    expect(await readFile(explicitFile, 'utf8')).toBe(originalBytes);
    expect(promptRequests).toHaveLength(beforeInvalid);
    const forked = await execute('', '--resume', explicitId, '--fork-session', '--session-id', forkId, 'Fork prompt');
    expect(forked.sessionId).toBe(forkId);
    expect(await readFile(explicitFile, 'utf8')).toBe(originalBytes);
    const forkSession = await historicalStore.loadPersisted(forkId, workspace);
    expect(forkSession.messages.map((m: { role: string }) => m.role)).toEqual(['user', 'assistant', 'user', 'assistant']);
    expect(promptRequests.at(-1)?.filter(m => m.role === 'user').map(m => m.content))
      .toEqual(['Explicit session prompt', 'Fork prompt']);

    // A real model/tool round in a non-persistent turn must produce neither
    // transcript nor runtime/journal files, even when a legacy env is present.
    await writeFile(join(workspace, 'ephemeral.txt'), 'EPHEMERAL_READ_RECEIPT');
    const priorSessions = (await contents('sessions')).sort();
    const priorRuntime = (await contents('runtime')).sort();
    const beforeEphemeralTool = promptRequests.length;
    const toolTurn = await execute('legacy', '--no-session-persistence', '--tools', 'file_read',
      'EPHEMERAL_TOOL_FIXTURE');
    expect(toolTurn.sessionId).toBeUndefined();
    const requests = promptRequests.slice(beforeEphemeralTool);
    expect(requests).toHaveLength(2);
    expect(requests[1].filter(message => message.role === 'tool').map(message => message.content).join(' '))
      .toContain('EPHEMERAL_READ_RECEIPT');
    expect((await contents('sessions')).sort()).toEqual(priorSessions);
    expect((await contents('runtime')).sort()).toEqual(priorRuntime);
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
}, 90000);

it('executes a configured prompt hook through the compiled CLI provider before the Core turn', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ocean-hook-contract-'));
  const home = join(root, 'home');
  const workspace = join(root, 'workspace');
  const requests: any[] = [];
  const server = createServer(async (req, res) => {
    try {
      if (req.method !== 'POST' || req.url !== '/v1/chat/completions') return res.writeHead(404).end();
      let raw = '';
      for await (const part of req) raw += part;
      const body = JSON.parse(raw);
      requests.push(body);
      const hook = body.messages.some((m: any) => m.role === 'system' && m.content.includes('evaluating a lifecycle hook'));
      if (hook) {
        const payload = body.messages.find((m: any) => m.role === 'user')?.content ?? '';
        const verdict = payload.includes('BLOCK_FIXTURE') ? { ok: false, reason: 'fixture rejected' } : payload.includes('INVALID_FIXTURE') ? { ok: true, permission: 'allow' } : { ok: true };
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ id: 'hook', object: 'chat.completion', created: 1, model: body.model, choices: [{ index: 0, message: { role: 'assistant', content: JSON.stringify(verdict) }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }));
      }
      const chunk = (delta: object, finish_reason: string | null) => 'data: ' + JSON.stringify({ id: 'core', object: 'chat.completion.chunk', created: 1, model: body.model, choices: [{ index: 0, delta, finish_reason }] }) + '\n\n';
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(chunk({ role: 'assistant', content: 'HOOK_ALLOWED' }, null) + chunk({}, 'stop') + 'data: [DONE]\n\n');
    } catch { res.destroy(); }
  });
  server.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Expected loopback fixture');
    await mkdir(join(home, '.ocean'), { recursive: true });
    await mkdir(workspace, { recursive: true });
    await writeFile(join(home, '.ocean', 'hooks.json'), JSON.stringify({ hooks: { UserPromptSubmit: [{ hooks: [{ type: 'prompt', prompt: 'Evaluate $ARGUMENTS' }] }] } }), { mode: 0o600 });
    const env = { ...process.env, HOME: home, USERPROFILE: home, OCEAN_API_KEY: 'local-fixture', OCEAN_GATEWAY_URL: 'http://127.0.0.1:1', DEFAULT_AI_PROVIDER: 'local', LOCAL_API_KEY: 'local-fixture', LOCAL_BASE_URL: `http://127.0.0.1:${addr.port}/v1`, LOCAL_MODEL: 'hook-fixture' };
    const launch = (prompt: string) => {
      const proc = promisify(execFile)(process.execPath, [...cliTestArgs(), '-p', '--output-format', 'json', '--workspace', workspace, '--user', 'hook-fixture', '--model', 'hook-fixture', '--no-session-persistence', '--tools', '', prompt], { cwd: workspace, env, timeout: 15000 });
      proc.child.stdin?.end();
      return proc;
    };
    expect(JSON.parse((await launch('ALLOW_FIXTURE')).stdout)).toMatchObject({ status: 'succeeded', text: 'HOOK_ALLOWED' });
    expect(requests).toHaveLength(2);
    expect(requests[0].stream).not.toBe(true);
    expect(requests[0].tools ?? []).toHaveLength(0);
    expect(requests[0].messages.find((m: any) => m.role === 'user').content).toContain('"hook_event_name":"UserPromptSubmit"');
    expect(requests[1].messages.some((m: any) => m.role === 'user' && m.content === 'ALLOW_FIXTURE')).toBe(true);
    await expect(launch('BLOCK_FIXTURE')).rejects.toBeDefined();
    expect(requests).toHaveLength(3);
    await expect(launch('INVALID_FIXTURE')).rejects.toBeDefined();
    expect(requests).toHaveLength(4);
    // The same durable stream session owns both turns, with only one start/end pair.
    const hookLog = join(workspace, 'session-hooks.jsonl');
    await writeFile(join(workspace, 'session-hook.cjs'), "const fs = require('node:fs'); const input = JSON.parse(fs.readFileSync(0, 'utf8')); fs.appendFileSync('session-hooks.jsonl', JSON.stringify(input) + '\\n');");
    const command = '"' + process.execPath + '" session-hook.cjs';
    await writeFile(join(home, '.ocean', 'hooks.json'), JSON.stringify({ hooks: {
      SessionStart: [{ hooks: [{ type: 'command', command }] }],
      SessionEnd: [{ hooks: [{ type: 'command', command }] }],
      UserPromptSubmit: [{ hooks: [{ type: 'command', command }] }],
    } }), { mode: 0o600 });
    const single = await launch('LIFECYCLE_SINGLE');
    expect(JSON.parse(single.stdout)).toMatchObject({ status: 'succeeded' });
    const singleEvents = (await readFile(hookLog, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
    expect(singleEvents.map(event => event.hook_event_name)).toEqual(['SessionStart', 'UserPromptSubmit', 'SessionEnd']);
    expect(singleEvents[0].session_id).toBe(singleEvents[2].session_id);
    await writeFile(hookLog, '');
    const stream = promisify(execFile)(process.execPath, [...cliTestArgs(), '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--workspace', workspace, '--user', 'hook-fixture', '--model', 'hook-fixture', '--tools', ''], { cwd: workspace, env, timeout: 20000 });
    stream.child.stdin?.end(JSON.stringify({ type: 'user', text: 'LIFECYCLE_FIRST' }) + '\n' + JSON.stringify({ type: 'user', text: 'LIFECYCLE_SECOND' }) + '\n');
    const streamResults = (await stream).stdout.trim().split('\n').map(line => JSON.parse(line)).filter(event => event.type === 'result');
    expect(streamResults.map(event => event.status)).toEqual(['succeeded', 'succeeded']);
    expect(streamResults[0].sessionId).toBe(streamResults[1].sessionId);
    const streamEvents = (await readFile(hookLog, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
    expect(streamEvents.map(event => event.hook_event_name)).toEqual(['SessionStart', 'UserPromptSubmit', 'UserPromptSubmit', 'SessionEnd']);
    expect(streamEvents[0].session_id).toBe(streamResults[0].sessionId);
    expect(streamEvents[3].session_id).toBe(streamResults[0].sessionId);
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
}, 60000);
