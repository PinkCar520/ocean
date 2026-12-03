import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';

const callId = 'policy-write';
const tsx = createRequire(import.meta.url).resolve('tsx');
const cli = fileURLToPath(new URL('../index.ts', import.meta.url));

it.each([
  { name: 'rejects stale approval after a live policy edit', interrupt: false, status: 'failed', exit: 1 },
  { name: 'reports an interrupted turn when the host explicitly denies and interrupts', interrupt: true, status: 'interrupted', exit: 0 },
])('$name', async ({ interrupt, status, exit }) => {
  const root = await mkdtemp(join(tmpdir(), 'ocean-cli-policy-edit-'));
  const home = join(root, 'home');
  const workspace = join(root, 'workspace');
  const output = join(workspace, 'effect.txt');
  let staleWrite = false;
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
      const continueOnly = messages.some((m: { role: string; content?: string }) => m.role === 'tool' ||
        (m.role === 'user' && m.content === 'continue after interruption'));
      const delta = continueOnly ? { role: 'assistant', content: 'RECOVERED' } : {
        role: 'assistant',
        tool_calls: [{
          index: 0, id: callId, type: 'function',
          function: { name: 'file_write', arguments: JSON.stringify({ path: 'effect.txt', content: 'fixture write' }) },
        }],
      };
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      function chunk(delta: object, finish_reason: string | null) {
        return `data: ${JSON.stringify({
          id: 'policy-fixture', model, created: 1, object: 'chat.completion.chunk',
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
    const env = {
      ...process.env, HOME: home, USERPROFILE: home, OCEAN_AGENT_CORE: '',
      OCEAN_API_KEY: 'cli-crash-test', OCEAN_GATEWAY_URL: 'http://127.0.0.1:1',
      DEFAULT_AI_PROVIDER: 'local', LOCAL_API_KEY: 'local-test',
      LOCAL_BASE_URL: `http://127.0.0.1:${address.port}/v1`, LOCAL_MODEL: 'policy-fixture',
    };

    async function awaitApproval() {
      const child = spawn(process.execPath, [
        '--import', tsx, cli, '-p', '--workspace', workspace, '--user', 'cli-crash-test',
        '--permission-mode', 'default', '--setting-sources', 'user', '--model', 'policy-fixture',
        '--tools', 'file_write', '--permission-prompt-tool', 'stdio',
        '--input-format', 'stream-json', '--output-format', 'stream-json',
      ], { cwd: workspace, env, stdio: ['pipe', 'pipe', 'pipe'] });
      const closed = once(child, 'close');
      const lines = createInterface({ input: child.stdout });
      const events: Array<{ type: string; sessionId?: string; request_id?: string; request?: object }> = [];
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
          staleWrite ||= await readFile(output, 'utf8').then(() => true, () => false);
          await delay(15);
        }
        throw new Error(`CLI fixture stalled: ${stderr} ${JSON.stringify(events)}`);
      }
      try {
        send({ type: 'user', text: 'write once' });
        const approval = await until(() => events.find(e => e.type === 'control_request'));
        expect(approval.request).toMatchObject({ subtype: 'can_use_tool', tool_name: 'file_write', tool_use_id: callId });
        if (!interrupt) {
          await writeFile(join(home, '.ocean', 'settings.json'), JSON.stringify({ deny: ['file_write'] }), { mode: 0o600 });
        }
        send({ type: 'control_response', response: {
          request_id: approval.request_id, subtype: 'success',
          response: interrupt ? { behavior: 'deny', interrupt: true, toolUseID: callId } : { behavior: 'allow', toolUseID: callId },
        } });
        await until(() => events.some(event => event.type === 'result') || staleWrite);
        if (staleWrite) throw new Error('The declined or stale approval unexpectedly executed the tool');
        const result = events.find(event => event.type === 'result');
        expect(result).toMatchObject({
          status, sessionId: expect.any(String),
          ...(interrupt ? {} : { error: expect.stringMatching(/policy change|denied/) }),
        });
        child.stdin.end();
        expect((await closed)[0]).toBe(exit);
        return result!.sessionId!;
      } finally {
        lines.close();
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
        await closed;
      }
    }

    const sessionId = await awaitApproval();
    expect(requests).toHaveLength(1);
    if (interrupt) {
      const { stdout } = await promisify(execFile)(process.execPath, [
        '--import', tsx, cli, '-p', '--workspace', workspace, '--user', 'cli-crash-test',
        '--model', 'policy-fixture', '--tools', '', '--output-format', 'json', '--resume', sessionId,
        'continue after interruption',
      ], { cwd: workspace, env, timeout: 8000 });
      expect(JSON.parse(stdout)).toMatchObject({ status: 'succeeded', sessionId, text: 'RECOVERED' });
      expect(requests).toHaveLength(2);
    }
    await expect(readFile(output)).rejects.toMatchObject({ code: 'ENOENT' });
  } finally {
    provider.closeAllConnections();
    await new Promise<void>(resolve => provider.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
}, 30000);
