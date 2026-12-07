import { cliTestArgs } from './cliTestArgs.js';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';

it('distinguishes absent and empty Skill allowlists in the default CLI execution path', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ocean-cli-skill-scope-'));
  const home = join(root, 'home');
  const telemetry: any[] = [];
  const collector = createServer(async (req, res) => {
    try {
      if (req.method !== 'POST' || req.url !== '/v1/traces') { res.writeHead(404).end(); return; }
      let raw = '';
      for await (const chunk of req) raw += chunk;
      telemetry.push(...JSON.parse(raw).resourceSpans.flatMap((r: any) => r.scopeSpans.flatMap((s: any) => s.spans)));
      res.writeHead(200, { 'content-type': 'application/json' }).end('{}');
    } catch { res.writeHead(400).end(); }
  });
  const requests: unknown[][] = [];
  const visibleTools: string[][] = [];
  let obeyEmptyScope = false;
  let skillName = 'scope-fixture';
  const server = createServer(async (req, res) => {
    try {
      if (req.method !== 'POST' || req.url !== '/v1/chat/completions') return res.writeHead(404).end();
      let body = '';
      for await (const part of req) body += part;
      const { model, messages, tools } = JSON.parse(body);
      requests.push(messages);
      const names = (Array.isArray(tools) ? tools : []).map((tool: { function: { name: string } }) => tool.function.name);
      visibleTools.push(names);
      const results = messages.filter((message: { role: string }) => message.role === 'tool').length;
      const requested = ['activate_skill', 'file_read'][results];
      // One scenario obeys the projected scope; another deliberately returns
      // a hidden tool to exercise the independent execution fence.
      const name = obeyEmptyScope && requested && !names.includes(requested) ? undefined : requested;
      const delta = name ? { role: 'assistant', tool_calls: [{
        index: 0, id: `skill-scope-${results}`, type: 'function', function: {
          name, arguments: JSON.stringify(results === 0 ? { skill_name: skillName } : { path: 'note.txt' }),
        },
      }] } : { role: 'assistant', content: 'SCOPE_OK' };
      const chunk = (delta: object, finish_reason: string | null) => 'data: ' + JSON.stringify({
        id: 'skill-scope-fixture', object: 'chat.completion.chunk', created: 1, model,
        choices: [{ index: 0, delta, finish_reason }],
      }) + '\n\n';
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(chunk(delta, null) + chunk({}, name ? 'tool_calls' : 'stop') + 'data: [DONE]\n\n');
    } catch { res.destroy(); }
  });
  server.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Expected loopback provider');


    collector.listen(0, '127.0.0.1');
    await once(collector, 'listening');
    const otlp = collector.address();
    if (!otlp || typeof otlp === 'string') throw Error('Expected loopback collector');
    const env = { ...process.env, HOME: home, USERPROFILE: home, OCEAN_AGENT_CORE: '',
      OCEAN_ENABLE_TELEMETRY: 'true', OTEL_SDK_DISABLED: 'false', OTEL_TRACES_EXPORTER: 'otlp',
      OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: 'http://127.0.0.1:' + otlp.port + '/v1/traces',
      OTEL_EXPORTER_OTLP_COMPRESSION: 'none', OTEL_EXPORTER_OTLP_TRACES_COMPRESSION: 'none',

      OCEAN_API_KEY: 'fixture', OCEAN_GATEWAY_URL: 'http://127.0.0.1:1',
      DEFAULT_AI_PROVIDER: 'local', LOCAL_API_KEY: 'fixture',
      LOCAL_BASE_URL: `http://127.0.0.1:${addr.port}/v1`, LOCAL_MODEL: 'scope-fixture' };
    await mkdir(home);
    for (const scenario of ['absent', 'empty-obey', 'empty-adversarial', 'reserved-name-adversarial'] as const) {
      const empty = scenario !== 'absent';
      obeyEmptyScope = scenario === 'empty-obey';
      skillName = scenario === 'reserved-name-adversarial' ? '__proto__' : 'scope-fixture';
      const workspace = join(root, 'scope-' + scenario);
      const skill = join(workspace, '.ocean', 'skills', 'scope-fixture');
      await mkdir(skill, { recursive: true });
      await writeFile(join(workspace, 'note.txt'), 'SCOPE_FILE_CONTENT');
      await writeFile(join(skill, 'SKILL.md'), [
        '---', 'name: ' + skillName, 'description: Scope fixture',
        ...(empty ? ['allowed-tools: []'] : []), '---', 'SCOPE_ACTIVATION_GUIDANCE',
      ].join('\n'));
      const start = requests.length;
      const traceStart = telemetry.length;
      const proc = promisify(execFile)(process.execPath, [
        ...cliTestArgs(), '-p', '--output-format', 'json', '--workspace', workspace,
        '--user', 'scope-fixture', '--model', 'scope-fixture',
        '--tools', 'activate_skill,file_read', '--setting-sources', '', 'Check the scope fixture.',
      ], { cwd: workspace, env, timeout: 12000 });
      proc.child.stdin?.end();
      const outcome = await proc.then(result => ({ ok: true, stdout: result.stdout }),
        error => ({ ok: false, stdout: String(error.stdout ?? '') }));
      const result = JSON.parse(outcome.stdout);
      const spans = telemetry.slice(traceStart);
      const activations = spans.flatMap(s => s.events ?? []).filter(e => e.name === 'ocean.skill.activated');
      expect(activations).toHaveLength(1);
      expect(activations[0].attributes).toEqual(expect.arrayContaining([{ key: 'ocean.skill.mode', value: { stringValue: 'invoked' } }]));
      for (const secret of ['SCOPE_ACTIVATION_GUIDANCE', 'SCOPE_FILE_CONTENT', 'Check the scope fixture.', 'scope-fixture', workspace]) expect(JSON.stringify(spans)).not.toContain(secret);
      const calls = requests.slice(start);
      expect(calls.length, JSON.stringify(result)).toBeGreaterThanOrEqual(2);
      expect(JSON.stringify(calls[0])).not.toContain('SCOPE_ACTIVATION_GUIDANCE');
      expect(JSON.stringify(calls[1])).toContain('SCOPE_ACTIVATION_GUIDANCE');
      expect(visibleTools[start]).toEqual(expect.arrayContaining(['activate_skill', 'file_read']));
      expect(visibleTools[start + 1]).toEqual(empty ? [] : expect.arrayContaining(['activate_skill', 'file_read']));
      const adversarial = scenario === 'empty-adversarial' || scenario === 'reserved-name-adversarial';
      expect(outcome.ok).toBe(!adversarial);
      if (adversarial) {
        expect(calls).toHaveLength(2);
        expect(result).toMatchObject({ status: 'failed', error: expect.stringContaining('denied by policy') });
        expect(JSON.stringify(calls)).not.toContain('SCOPE_FILE_CONTENT');
      } else if (scenario === 'empty-obey') {
        expect(calls).toHaveLength(2);
        expect(result).toMatchObject({ status: 'succeeded', text: 'SCOPE_OK' });
        expect(JSON.stringify(calls)).not.toContain('SCOPE_FILE_CONTENT');
      } else {
        expect(calls).toHaveLength(3);
        expect(result).toMatchObject({ status: 'succeeded', text: 'SCOPE_OK' });
        expect(JSON.stringify(calls[2])).toContain('SCOPE_FILE_CONTENT');
      }
    }
  } finally {
    collector.closeAllConnections();
    if (collector.listening) await new Promise<void>(resolve => collector.close(() => resolve()));
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
}, 65000);

it('executes a fork Skill in the compiled CLI child context and returns only the child result', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ocean-cli-skill-fork-'));
  const home = join(root, 'home');
  const requests: Array<{ messages: unknown[]; tools: string[] }> = [];
  const server = createServer(async (req, res) => {
    try {
      let body = ''; for await (const part of req) body += part;
      const { model, messages, tools } = JSON.parse(body);
      const names = (tools ?? []).map((tool: { function: { name: string } }) => tool.function.name);
      requests.push({ messages, tools: names });
      const serialized = JSON.stringify(messages);
      const child = serialized.includes('FORK_PRIVATE_INSTRUCTIONS');
      const result = serialized.includes('FORK_CHILD_RESULT');
      const delta = child ? { role: 'assistant', content: 'FORK_CHILD_RESULT' } :
        result ? { role: 'assistant', content: 'FORK_PARENT_RESULT' } :
        { role: 'assistant', tool_calls: [{ index: 0, id: 'fork-skill-call', type: 'function',
          function: { name: 'activate_skill', arguments: JSON.stringify({ skill_name: 'fork-fixture' }) } }] };
      const chunk = (d: object, finish_reason: string | null) => 'data: ' + JSON.stringify({
        id: 'fork-fixture', object: 'chat.completion.chunk', created: 1, model,
        choices: [{ index: 0, delta: d, finish_reason }],
      }) + '\n\n';
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(chunk(delta, null) + chunk({}, child || result ? 'stop' : 'tool_calls') + 'data: [DONE]\n\n');
    } catch { res.destroy(); }
  });
  server.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening'); const addr = server.address();
    if (!addr || typeof addr === 'string') throw Error('Expected loopback provider');
    await mkdir(home);
    const skillDir = join(root, '.ocean', 'skills', 'fork-fixture');
    await mkdir(skillDir, { recursive: true });
    await writeFile(join(skillDir, 'SKILL.md'), ['---', 'name: fork-fixture', 'description: Fork fixture',
      'context: fork', 'allowed-tools: []', '---', 'FORK_PRIVATE_INSTRUCTIONS'].join('\n'));
    const env = { ...process.env, HOME: home, USERPROFILE: home, OCEAN_AGENT_CORE: '',
      OCEAN_API_KEY: 'fixture', OCEAN_GATEWAY_URL: 'http://127.0.0.1:1', DEFAULT_AI_PROVIDER: 'local',
      LOCAL_API_KEY: 'fixture', LOCAL_BASE_URL: `http://127.0.0.1:${addr.port}/v1`, LOCAL_MODEL: 'fork-fixture' };
    const proc = promisify(execFile)(process.execPath, [...cliTestArgs(), '-p', '--output-format', 'json', '--workspace', root,
      '--user', 'fork-fixture', '--model', 'fork-fixture', '--tools', 'activate_skill,file_read', '--setting-sources', '',
      'Run the fork fixture.'], { cwd: root, env, timeout: 20000 });
    proc.child.stdin?.end();
    const result = JSON.parse((await proc).stdout);
    expect(result).toMatchObject({ status: 'succeeded', text: 'FORK_PARENT_RESULT' });
    expect(requests).toHaveLength(3);
    expect(JSON.stringify(requests[0].messages)).not.toContain('FORK_PRIVATE_INSTRUCTIONS');
    expect(JSON.stringify(requests[1].messages)).toContain('FORK_PRIVATE_INSTRUCTIONS');
    expect(requests[1].tools).toEqual([]);
    expect(JSON.stringify(requests[2].messages)).not.toContain('FORK_PRIVATE_INSTRUCTIONS');
    expect(JSON.stringify(requests[2].messages)).toContain('FORK_CHILD_RESULT');
    expect(requests[2].tools).toEqual(expect.arrayContaining(['activate_skill', 'file_read']));
  } finally {
    server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
}, 35000);
