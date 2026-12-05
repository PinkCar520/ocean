import { SessionStore } from '../utils/session-store.js';
import { execFile, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';
import { cliTestArgs } from './cliTestArgs.js';

it.skipIf(process.platform === 'win32')('fixes a real failing project through read, edit, shell verification and durable session', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'ocean-engineering-e2e-')));
  const home = join(root, 'home');
  const workspace = join(root, 'project');
  const calls = [
    { name: 'file_read', arguments: { path: 'sum.cjs' } },
    { name: 'file_edit', arguments: { path: 'sum.cjs', old_string: 'a - b', new_string: 'a + b' } },
    { name: 'bash', arguments: { command: 'node --test sum.test.cjs' } },
  ];
  const requests: Array<Array<{ role: string; content: unknown }>> = [];
  const server = createServer(async (req, res) => {
    try {
      if (req.method !== 'POST' || req.url !== '/v1/chat/completions') {
        res.writeHead(404).end();
        return;
      }
      let raw = '';
      for await (const part of req) raw += part;
      const body = JSON.parse(raw);
      requests.push(body.messages);
      const n = requests.length - 1;
      if (n > calls.length) { res.writeHead(500).end(); return; }
      const tool = calls[n];
      const delta = tool
        ? { role: 'assistant', tool_calls: [{ index: 0, id: 'engineering-' + n, type: 'function',
            function: { name: tool.name, arguments: JSON.stringify(tool.arguments) } }] }
        : { role: 'assistant', content: 'ENGINEERING_FIX_COMPLETE' };
      const chunk = (value: object, finish: string | null) => 'data: ' + JSON.stringify({
        id: 'engineering-fixture', object: 'chat.completion.chunk', created: 1, model: body.model,
        choices: [{ index: 0, delta: value, finish_reason: finish }],
      }) + '\n\n';
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(chunk(delta, null) + chunk({}, tool ? 'tool_calls' : 'stop') + 'data: [DONE]\n\n');
    } catch { res.destroy(); }
  });
  try {
    await mkdir(home);
    await mkdir(workspace);
    const source = 'module.exports = (a, b) => a - b;\n';
    const test = "const { test } = require('node:test');\nconst assert = require('node:assert/strict');\nconst sum = require('./sum.cjs');\ntest('adds numbers', () => assert.equal(sum(2, 3), 5));\n";
    await writeFile(join(workspace, 'sum.cjs'), source);
    await writeFile(join(workspace, 'sum.test.cjs'), test);
    const git = (...args: string[]) => execFileSync('git', args, { cwd: workspace, encoding: 'utf8' });
    git('init', '-q');
    git('add', 'sum.cjs', 'sum.test.cjs');
    // Compare against the staged original; do not depend on a user's Git identity or hooks.
    expect(() => execFileSync(process.execPath, ['--test', 'sum.test.cjs'], { cwd: workspace, stdio: 'pipe' })).toThrow();
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw Error('Expected loopback provider');
    const env = { ...process.env, HOME: home, USERPROFILE: home, OCEAN_AGENT_CORE: '',
      OCEAN_API_KEY: 'engineering-fixture', OCEAN_GATEWAY_URL: 'http://127.0.0.1:1',
      DEFAULT_AI_PROVIDER: 'local', LOCAL_API_KEY: 'fixture', LOCAL_MODEL: 'engineering-fixture',
      LOCAL_BASE_URL: 'http://127.0.0.1:' + addr.port + '/v1' };
    const launch = promisify(execFile)(process.execPath, [
      ...cliTestArgs(), '-p', '--output-format', 'json', '--workspace', workspace,
      '--user', 'engineering-fixture', '--model', 'engineering-fixture',
      '--tools', 'file_read,file_edit,bash', '--setting-sources', '',
      '--allow-tool', 'file_edit', '--allow-tool', 'bash', '--max-turns', '8',
      'Fix the sum implementation and run its tests. Do not change the test.',
    ], { cwd: workspace, env, timeout: 25000, encoding: 'utf8' });
    launch.child.stdin?.end();
    const { stdout } = await launch;
    const result = JSON.parse(stdout);
    expect(result).toMatchObject({ status: 'succeeded', text: 'ENGINEERING_FIX_COMPLETE', sessionId: expect.any(String) });
    expect(requests).toHaveLength(4);
    const toolResult = (request: typeof requests[number]) =>
      JSON.stringify(request.filter(message => message.role === 'tool').at(-1)?.content);
    expect(toolResult(requests[1])).toContain('a - b');
    expect(toolResult(requests[3])).toMatch(/pass 1|ok 1/);
    expect(await readFile(join(workspace, 'sum.cjs'), 'utf8')).toBe(source.replace('a - b', 'a + b'));
    expect(await readFile(join(workspace, 'sum.test.cjs'), 'utf8')).toBe(test);
    expect(git('diff', '--name-only').trim()).toBe('sum.cjs');
    expect(execFileSync(process.execPath, ['--test', 'sum.test.cjs'], { cwd: workspace, encoding: 'utf8' })).toMatch(/pass 1/);
    const saved = await new SessionStore(join(home, '.ocean', 'sessions')).loadPersisted(result.sessionId, workspace);
    expect(JSON.stringify(saved.messages)).toContain('ENGINEERING_FIX_COMPLETE');
    const command = async (...args: string[]) => (await promisify(execFile)(process.execPath, [...cliTestArgs(), ...args],
      {cwd:workspace,env,encoding:'utf8',timeout:10000})).stdout;
    const listed = JSON.parse(await command('sessions','list','--workspace',workspace));
    expect(listed).toEqual(expect.arrayContaining([expect.objectContaining({id:result.sessionId})]));
    expect(JSON.parse(await command('sessions','history',result.sessionId,'--workspace',workspace))).toEqual(saved.messages);
    const other = join(root,'other-workspace');
    await mkdir(other);
    expect(JSON.parse(await command('sessions','list','--workspace',other))).toEqual([]);
    await expect(command('sessions','history',result.sessionId,'--workspace',other)).rejects.toMatchObject({code:1,stderr:expect.stringContaining('different workspace')});
    expect(requests).toHaveLength(4);

  } finally {
    if (server.listening) {
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
    await rm(root, { recursive: true, force: true });
  }
}, 80000);
