import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';
import { SessionStore } from '../utils/session-store.js';
import { FileRuntimeEventStore } from '../utils/runtime-event-store.js';
import { replayRuntime } from '@ocean/core';

const cli = fileURLToPath(new URL('../index.ts', import.meta.url));
const tsx = createRequire(import.meta.url).resolve('tsx');

it('uses the delegated child on the default Core CLI path without privilege escalation and cancels an active child', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ocean-delegation-entry-'));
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
  const requests: Array<{
    tools?: Array<{ function: { name: string } }>;
    messages: Array<{ role: string; content?: string }>;
  }> = [];
  let childState: 'not-started' | 'waiting' | 'closed' = 'not-started';
  const provider = createServer(async (incoming, reply) => {
    try {
      let bytes = '';
      for await (const part of incoming) bytes += part;
      const request = JSON.parse(bytes);
      requests.push(request);
      const user = request.messages.findLast((message: { role: string }) => message.role === 'user')?.content;
      const hasResult = request.messages.some((message: { role: string }) => message.role === 'tool');
      if (user === 'inspect until interrupted') {
        reply.once('close', () => { childState = 'closed'; });
        reply.writeHead(200, { 'content-type': 'text/event-stream' });
        reply.flushHeaders();
        childState = 'waiting';
        return;
      }
      const cancelling = user === 'cancel the delegation';
      const delegated = (user === 'delegate the fixture' || cancelling) && !hasResult &&
        request.tools?.some((tool: { function: { name: string } }) => tool.function.name === 'delegate_task');
      const delta = delegated
        ? { role: 'assistant', tool_calls: [{
            index: 0, id: cancelling ? 'delegate-cancel' : 'delegate-fixture', type: 'function',
            function: { name: 'delegate_task', arguments: JSON.stringify({ agent: 'review',
              task: cancelling ? 'inspect until interrupted' : 'inspect one file' }) },
          }] }
        : { role: 'assistant', content: user === 'inspect one file' ? 'child-proof' : hasResult ? 'parent-proof' : 'no-delegation' };
      const chunk = (delta: object, finish_reason: string | null) => `data: ${JSON.stringify({
        id: 'delegate-provider', object: 'chat.completion.chunk', created: 1, model: 'delegate-model',
        choices: [{ index: 0, delta, finish_reason }],
      })}\n\n`;
      reply.writeHead(200, { 'content-type': 'text/event-stream' });
      reply.end(chunk(delta, null) + chunk({}, delegated ? 'tool_calls' : 'stop') + 'data: [DONE]\n\n');
    } catch {
      reply.destroy();
    }
  });
  provider.listen(0, '127.0.0.1');
  try {
    await once(provider, 'listening');
    const address = provider.address();
    if (!address || typeof address === 'string') throw new Error('Expected loopback provider');
    const agents = join(root, '.ocean', 'agents');
    await mkdir(agents, { recursive: true });
    await writeFile(join(agents, 'review.md'),
      '---\nname: review\ndescription: Inspect the fixture\ntools: file_read,bash\nmaxTurns: 2\n---\nRead only.');
    collector.listen(0, '127.0.0.1');
    await once(collector, 'listening');
    const otlp = collector.address();
    if (!otlp || typeof otlp === 'string') throw Error('Expected loopback collector');
    const env = {
      ...process.env, HOME: root, USERPROFILE: root, OCEAN_AGENT_CORE: '',
      OCEAN_ENABLE_TELEMETRY: 'true', OTEL_SDK_DISABLED: 'false', OTEL_TRACES_EXPORTER: 'otlp',
      OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: 'http://127.0.0.1:' + otlp.port + '/v1/traces',
      OTEL_EXPORTER_OTLP_COMPRESSION: 'none', OTEL_EXPORTER_OTLP_TRACES_COMPRESSION: 'none',

      OCEAN_API_KEY: 'test-only', OCEAN_GATEWAY_URL: 'http://127.0.0.1:1',
      DEFAULT_AI_PROVIDER: 'local', LOCAL_MODEL: 'delegate-model', LOCAL_API_KEY: 'test-only',
      LOCAL_BASE_URL: `http://127.0.0.1:${address.port}/v1`,
    };
    const invoke = (...args: string[]) => promisify(execFile)(process.execPath, [
      '--import', tsx, cli, '-p', '--model', 'delegate-model', '--user', 'test-only',
      '--workspace', root, '--setting-sources', '', '--output-format', 'json', ...args, 'delegate the fixture',
    ], { cwd: root, env, timeout: 12000 });
    const { stdout } = await invoke('--tools', 'delegate_task,file_read,bash');
    expect(JSON.parse(stdout)).toMatchObject({ status: 'succeeded', text: 'parent-proof' });
    expect(requests).toHaveLength(3);
    expect(requests[0].tools?.map(tool => tool.function.name)).toEqual(expect.arrayContaining(['delegate_task', 'file_read', 'Bash']));
    expect(requests[1].tools?.map(tool => tool.function.name)).toEqual(['file_read']);
    expect(requests[2].messages.some(message => message.role === 'tool' && message.content?.includes('child-proof'))).toBe(true);
    const session = await new SessionStore(join(root, '.ocean', 'sessions')).list(root);
    expect(session.filter(record => record.subagent)).toMatchObject([
      { subagent: { agent: 'review', status: 'succeeded', toolCallId: 'delegate-fixture' } },
    ]);

    const childSession = session.find(record => record.subagent?.toolCallId === 'delegate-fixture')!;
    expect(childSession.messages.map(message => message.role)).toEqual(['user', 'assistant']);
    expect(childSession.messages.at(-1)?.content).toBe('child-proof');
    const runtime = new FileRuntimeEventStore(join(root, '.ocean', 'runtime'));
    const attr = (span: any, key: string) => span.attributes?.find((a: any) => a.key === key)?.value?.stringValue;
    const delegation = telemetry.filter(s => s.name === 'ocean.subagent.execute' && attr(s, 'ocean.child.session.id') === childSession.id);
    expect(delegation).toHaveLength(1);
    expect(attr(delegation[0], 'ocean.operation.outcome')).toBe('succeeded');
    const childRunSpan = telemetry.find(s => s.name === 'ocean.agent.run' && attr(s, 'ocean.session.id') === childSession.id);
    expect(childRunSpan).toBeDefined();
    expect(childRunSpan.traceId).toBe(delegation[0].traceId);
    expect(childRunSpan.parentSpanId).toBe(delegation[0].spanId);
    const childRuns = await runtime.findSessionRuns(childSession.id);
    expect(childRuns).toHaveLength(1);
    expect(replayRuntime(childRuns[0], await runtime.read(childRuns[0]))).toMatchObject({
      sessionId: childSession.id, state: 'completed', completionVerified: true,
    });

    const omitted = await invoke('--tools', '');
    expect(JSON.parse(omitted.stdout)).toMatchObject({ status: 'succeeded', text: 'no-delegation' });
    expect(requests).toHaveLength(4);
    expect(requests[3].tools ?? []).toEqual([]);

    await expect(invoke('--tools', 'delegate_task', '--deny-tool', 'delegate_task')).rejects.toMatchObject({
      code: 1, stdout: expect.stringContaining('denied by policy'),
    });
    expect(requests).toHaveLength(5);

    const child = spawn(process.execPath, [
      '--import', tsx, cli, '-p', '--model', 'delegate-model', '--user', 'test-only',
      '--workspace', root, '--setting-sources', '', '--tools', 'delegate_task,file_read',
      '--input-format', 'stream-json', '--output-format', 'stream-json',
    ], { cwd: root, env, stdio: ['pipe', 'pipe', 'pipe'] });
    const closed = once(child, 'close');
    const lines = createInterface({ input: child.stdout });
    const events: Array<{ type: string; status?: string; sessionId?: string; response?: { request_id: string; subtype: string } }> = [];
    let stderr = '';
    child.stderr.on('data', chunk => { stderr += String(chunk); });
    child.stdin.on('error', () => { /* exit is checked below */ });
    lines.on('line', line => { try { events.push(JSON.parse(line)); } catch { /* diagnostics only */ } });
    const send = (event: object) => child.stdin.write(JSON.stringify(event) + '\n');
    const until = async (condition: () => boolean) => {
      const deadline = Date.now() + 7000;
      while (!condition()) {
        if (Date.now() > deadline || child.exitCode !== null)
          throw new Error(`Delegation interrupt stalled: ${stderr} ${JSON.stringify(events)}`);
        await delay(15);
      }
    };
    try {
      send({ type: 'user', text: 'cancel the delegation' });
      await until(() => childState === 'waiting');
      send({ type: 'control_request', request_id: 'interrupt-child', request: { subtype: 'interrupt' } });
      await until(() => childState === 'closed' && events.some(event => event.type === 'result'));
      expect(events.find(event => event.type === 'result')).toMatchObject({ status: 'interrupted', sessionId: expect.any(String) });
      expect(events.find(event => event.type === 'control_response' && event.response?.request_id === 'interrupt-child'))
        .toMatchObject({ response: { subtype: 'success' } });
      child.stdin.end();
      const exit = setTimeout(() => child.kill('SIGKILL'), 2000);
      try { expect((await closed)[0]).toBe(0); } finally { clearTimeout(exit); }
      expect(requests).toHaveLength(7);
      const persisted = await new SessionStore(join(root, '.ocean', 'sessions')).list(root);
      const originalSessionId = events.find(event => event.type === 'result')!.sessionId!;
      expect(persisted.filter(record => record.subagent?.toolCallId === 'delegate-cancel')).toMatchObject([
        { subagent: { status: 'cancelled', parentSessionId: originalSessionId } },
      ]);
      const cancelledSession = persisted.find(record => record.subagent?.toolCallId === 'delegate-cancel')!;
      const cancelled = telemetry.filter(s => s.name === 'ocean.subagent.execute' && attr(s, 'ocean.child.session.id') === cancelledSession.id);
      expect(cancelled).toHaveLength(1);
      expect(attr(cancelled[0], 'ocean.operation.outcome')).toBe('cancelled');
      for (const secret of ['inspect until interrupted', 'inspect one file', 'child-proof', 'parent-proof', 'delegate-model', 'test-only', root]) expect(JSON.stringify(telemetry)).not.toContain(secret);
      // A fresh process cannot restart the child via an unresolved parent Run.
      await expect(invoke('--tools', 'delegate_task', '--resume', originalSessionId)).rejects.toMatchObject({
        code: 1, stdout: expect.stringContaining('Unresolved tool effects'),
      });
      expect(requests).toHaveLength(7);
    } finally {
      lines.close();
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      await closed;
    }
  } finally {
    collector.closeAllConnections();
    if (collector.listening) await new Promise<void>(resolve => collector.close(() => resolve()));
    provider.closeAllConnections();
    await new Promise<void>(resolve => provider.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
}, 25000);
