import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { SessionStore } from '../utils/session-store.js';

const callId = 'crash-write';
const tsx = createRequire(import.meta.url).resolve('tsx');
const cli = fileURLToPath(new URL('../index.ts', import.meta.url));

it.skipIf(process.platform === 'win32')('CLI resume refuses an uncertain write after an actual SIGKILL', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ocean-cli-crash-'));
  const home = join(root, 'home');
  const workspace = join(root, 'workspace');
  const output = join(workspace, 'effect.txt');
  const ready = join(workspace, 'post-tool.ready');
  const release = join(workspace, 'post-tool.release');
  const requests: Array<Array<{ role: string; content: unknown }>> = [];
  const provider = createServer(async (req, res) => {
    try {
      if (req.method !== 'POST' || req.url !== '/v1/chat/completions') {
        res.writeHead(404).end();
        return;
      }
      let body = '';
      for await (const part of req) body += part;
      const { messages, model } = JSON.parse(body);
      requests.push(messages);
      const continueOnly = messages.filter((m: { role: string }) => m.role === 'user').at(-1)?.content === 'continue safely';
      const delta = continueOnly ? { role: 'assistant', content: 'RECOVERED' } : {
        role: 'assistant',
        tool_calls: [{
          index: 0, id: callId, type: 'function',
          function: { name: 'file_write', arguments: JSON.stringify({ path: 'effect.txt', content: 'initial effect' }) },
        }],
      };
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      function chunk(delta: object, finish_reason: string | null) {
        return `data: ${JSON.stringify({
          id: 'crash-fixture', model, created: 1, object: 'chat.completion.chunk',
          choices: [{ index: 0, delta, finish_reason }],
        })}\n\n`;
      }
      res.end(chunk(delta, null) + chunk({}, continueOnly ? 'stop' : 'tool_calls') + 'data: [DONE]\n\n');
    } catch {
      res.destroy();
    }
  });
  provider.listen(0, '127.0.0.1');
  try {
    await once(provider, 'listening');
    const address = provider.address();
    if (!address || typeof address === 'string') throw new Error('Expected TCP fixture');
    await mkdir(workspace);
    await mkdir(join(home, '.ocean'), { recursive: true });
    await writeFile(join(home, '.ocean', 'hooks.json'), JSON.stringify({
      hooks: { PostToolUse: [{ matcher: '^file_write$', hooks: [{ type: 'command', command: 'node crash-hook.cjs', timeout: 12 }] }] },
    }), { mode: 0o600 });
    // Hold the trusted test hook after file_write returns but before any result
    // is written to the tool journal or sent back to the provider.
    await writeFile(join(workspace, 'crash-hook.cjs'), [
      "const fs = require('node:fs');",
      "fs.writeFileSync('post-tool.ready', 'ready');",
      "const tick = setInterval(() => { if (fs.existsSync('post-tool.release')) process.exit(0); }, 20);",
      "setTimeout(() => { clearInterval(tick); process.exit(1); }, 10000).unref();",
    ].join('\n'));
    const store = new SessionStore(join(home, '.ocean', 'sessions'));
    const env = {
      ...process.env, HOME: home, USERPROFILE: home, OCEAN_AGENT_CORE: '',
      OCEAN_API_KEY: 'cli-crash-test', OCEAN_GATEWAY_URL: 'http://127.0.0.1:1',
      DEFAULT_AI_PROVIDER: 'local', LOCAL_API_KEY: 'local-test',
      LOCAL_BASE_URL: `http://127.0.0.1:${address.port}/v1`, LOCAL_MODEL: 'crash-fixture',
    };

    async function invoke(prompt: string, resume?: string, crash = false) {
      const child = spawn(process.execPath, [
        '--import', tsx, cli, '-p', '--workspace', workspace, '--user', 'cli-crash-test',
        '--permission-mode', 'default', '--setting-sources', '', '--model', 'crash-fixture',
        '--tools', 'file_write', '--permission-prompt-tool', 'stdio',
        '--input-format', 'stream-json', '--output-format', 'stream-json',
        ...(resume ? ['--resume', resume] : []),
      ], { cwd: workspace, env, stdio: ['pipe', 'pipe', 'pipe'] });
      const closed = once(child, 'close');
      const lines = createInterface({ input: child.stdout });
      const events: Array<{ type: string; sessionId?: string; request_id?: string; request?: object; status?: string; error?: string; delta?: string }> = [];
      let stderr = '';
      child.stderr.on('data', chunk => { stderr += String(chunk); });
      child.stdin.on('error', () => { /* exit is asserted below */ });
      lines.on('line', line => { try { events.push(JSON.parse(line)); } catch { /* ignore non-protocol output */ } });
      const send = (message: object) => child.stdin.write(JSON.stringify(message) + '\n');
      async function until<T>(check: () => T | Promise<T>): Promise<NonNullable<T>> {
        const deadline = Date.now() + 8000;
        while (Date.now() < deadline) {
          const value = await check();
          if (value) return value;
          if (child.exitCode !== null || child.signalCode !== null) break;
          await delay(15);
        }
        throw new Error(`CLI fixture stalled: ${stderr} ${JSON.stringify(events)}`);
      }
      try {
        send({ type: 'user', text: prompt });
        if (prompt !== 'continue safely') {
          const approval = await until(() => events.find(e => e.type === 'control_request'));
          expect(approval.request).toMatchObject({ subtype: 'can_use_tool', tool_name: 'file_write', tool_use_id: callId });
          send({ type: 'control_response', response: {
            request_id: approval.request_id, subtype: 'success', response: { behavior: 'allow', toolUseID: callId },
          } });
        }
        if (crash) {
          const session = await until(() => events.find(e => e.type === 'session')?.sessionId);
          await until(async () => await readFile(ready, 'utf8').catch(() => '') === 'ready');
          expect(await readFile(output, 'utf8')).toBe('initial effect');
          expect(await store.readToolCallJournal(session, workspace, callId)).toMatchObject({ state: 'executing' });
          expect(events.some(event => event.type === 'tool_result')).toBe(false);
          child.kill('SIGKILL');
          expect((await closed)[1]).toBe('SIGKILL');
          return { session, events };
        }

        const result = await until(() => events.find(e => e.type === 'result'));
        child.stdin.end();
        const timer = setTimeout(() => child.kill('SIGKILL'), 2000);
        try {
          const [code] = await closed;
          expect(code).toBe(prompt === 'continue safely' ? 0 : 1);
        } finally { clearTimeout(timer); }
        return { session: result.sessionId!, events, result };
      } finally {
        lines.close();
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
        await closed;
      }
    }

    const first = await invoke('write once', undefined, true);
    await writeFile(release, 'release');
    expect(requests).toHaveLength(1);
    await writeFile(output, 'external change after crash');

    const replay = await invoke('do not repeat the uncertain operation', first.session);
    expect(replay.result).toMatchObject({ sessionId: first.session, status: 'failed', error: expect.stringMatching(/outcome unknown/i) });
    expect(await readFile(output, 'utf8')).toBe('external change after crash');
    expect(await store.readToolCallJournal(first.session, workspace, callId)).toMatchObject({ state: 'executing' });

    const continuation = await invoke('continue safely', first.session);
    expect(continuation.result).toMatchObject({ sessionId: first.session, status: 'succeeded' });
    expect(continuation.events.filter(e => e.type === 'text_delta').map(e => e.delta).join('')).toContain('RECOVERED');
    expect(requests).toHaveLength(3);
    expect(requests[2]).toContainEqual(expect.objectContaining({ role: 'user', content: 'write once' }));
    expect(requests[2].some(message => message.role === 'tool')).toBe(false);
    const unknownOutcome = 'A previous tool operation in this session has an unknown outcome.';
    const hasNotice = (messages: (typeof requests)[number]) => messages.some(message =>
      message.role === 'system' && typeof message.content === 'string' && message.content.includes(unknownOutcome));
    expect(requests.map(hasNotice)).toEqual([false, true, true]);
    expect(await readFile(output, 'utf8')).toBe('external change after crash');
  } finally {
    await writeFile(release, 'release').catch(() => {});
    provider.closeAllConnections();
    await new Promise<void>(resolve => provider.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
}, 30000);
