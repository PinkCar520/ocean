import { cliTestArgs } from './cliTestArgs.js';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';

it('remembers and forgets an explicit project note without a permission grant, scoped to its workspace', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ocean-project-memory-'));
  const home = join(root, 'home');
  const project = join(root, 'project');
  const other = join(root, 'other');
  const note = 'MEMORY-FIXTURE: use the local test runner.';
  type Message = { role: string; content?: unknown };
  const calls: Message[][] = [];
  const provider = createServer(async (req, res) => {
    try {
      if (req.method !== 'POST' || req.url !== '/v1/chat/completions') return res.writeHead(404).end();
      let body = '';
      for await (const part of req) body += part;
      const { messages, model } = JSON.parse(body) as { messages: Message[]; model: string };
      calls.push(messages);
      const tail = messages.at(-1);
      const tool = tail?.role === 'user' && tail.content === 'remember the project note'
        ? { action: 'save', key: 'runner', text: note }
        : tail?.role === 'user' && tail.content === 'forget the project note'
          ? { action: 'forget', key: 'runner' } : undefined;
      const delta = tool ? {
        role: 'assistant',
        tool_calls: [{ index: 0, id: 'memory-' + tool.action, type: 'function',
          function: { name: 'project_memory', arguments: JSON.stringify(tool) } }],
      } : { role: 'assistant', content: 'FIXTURE_OK' };
      const chunk = (delta: object, reason: string | null) => 'data: ' + JSON.stringify({
        id: 'project-memory-fixture', model, created: 1, object: 'chat.completion.chunk',
        choices: [{ index: 0, delta, finish_reason: reason }],
      }) + '\n\n';
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(chunk(delta, null) + chunk({}, tool ? 'tool_calls' : 'stop') + 'data: [DONE]\n\n');
    } catch { res.destroy(); }
  });
  provider.listen(0, '127.0.0.1');
  try {
    await once(provider, 'listening');
    const address = provider.address();
    if (!address || typeof address === 'string') throw new Error('Expected local HTTP fixture');
    await Promise.all([mkdir(project), mkdir(other), mkdir(join(home, '.ocean'), { recursive: true })]);
    await writeFile(join(home, '.ocean', 'settings.json'), JSON.stringify({ mode: 'default' }), { mode: 0o600 });
    const env = { ...process.env, HOME: home, USERPROFILE: home, OCEAN_AGENT_CORE: '',
      OCEAN_API_KEY: 'fixture', OCEAN_GATEWAY_URL: 'http://127.0.0.1:1',
      DEFAULT_AI_PROVIDER: 'local', LOCAL_API_KEY: 'fixture',
      LOCAL_BASE_URL: `http://127.0.0.1:${address.port}/v1`, LOCAL_MODEL: 'project-memory-fixture' };


    async function run(cwd: string, prompt: string, ...extra: string[]) {
      const start = calls.length;
      const proc = promisify(execFile)(process.execPath, [
        ...cliTestArgs(), '-p', '--output-format', 'json', '--workspace', cwd,
        '--user', 'memory-fixture', '--model', 'project-memory-fixture',
        '--tools', 'project_memory', '--setting-sources', 'user', ...extra, prompt,
      ], { cwd, env, timeout: 10000 });
      proc.child.stdin?.end();
      const result = JSON.parse((await proc).stdout);
      expect(result).toMatchObject({ status: 'succeeded', text: 'FIXTURE_OK' });
      return { id: result.sessionId, requests: calls.slice(start) };
    }
    const system = (m: Message[]) => m.filter(x => x.role === 'system').map(x => String(x.content)).join('\n');
    const toolOutput = (messages: Message[]) => {
      const content = messages.find(message => message.role === 'tool')?.content;
      return typeof content === 'string' ? JSON.parse(content) : content;
    };
    const first = await run(project, 'remember the project note');
    expect(first.requests).toHaveLength(2);
    expect(toolOutput(first.requests[1])).toMatchObject({ key: 'runner', saved: true, count: 1 });
    const recall = await run(project, 'check project context');
    expect(recall.id).not.toBe(first.id);
    expect(system(recall.requests[0])).toContain(note);
    expect(system(recall.requests[0])).toContain('current user instructions take precedence');
    const invocationDenied = await run(project, 'check memory denied by invocation settings', '--settings', JSON.stringify({ deny: ['project_memory'] }));
    expect(system(invocationDenied.requests[0])).not.toContain(note);
    const invocationAsked = await run(project, 'check memory requiring invocation approval', '--settings', JSON.stringify({ ask: ['project_memory'] }));
    expect(system(invocationAsked.requests[0])).not.toContain(note);
    const unrelated = await run(other, 'check isolated project context');
    expect(system(unrelated.requests[0])).not.toContain(note);

    const settings = join(home, '.ocean', 'settings.json');
    await writeFile(settings, JSON.stringify({ deny: ['Read(~/.ocean/memory/**)'] }));
    const deniedRecall = await run(project, 'check project context with denied memory');
    expect(system(deniedRecall.requests[0])).not.toContain(note);
    await writeFile(settings, JSON.stringify({ ask: ['project_memory'] }));
    const askRecall = await run(project, 'check project context requiring approval');
    expect(system(askRecall.requests[0])).not.toContain(note);
    await writeFile(settings, JSON.stringify({ mode: 'default' }));

    const removed = await run(project, 'forget the project note');
    expect(removed.requests).toHaveLength(2);
    expect(toolOutput(removed.requests[1])).toMatchObject({ key: 'runner', saved: false, count: 0 });
    const after = await run(project, 'check project context after forgetting');
    expect(system(after.requests[0])).not.toContain(note);
  } finally {
    provider.closeAllConnections();
    await new Promise<void>(resolve => provider.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
}, 45000);
