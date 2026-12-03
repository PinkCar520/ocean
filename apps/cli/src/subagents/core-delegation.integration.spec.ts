import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';
import { SessionStore } from '../utils/session-store.js';

const cli = fileURLToPath(new URL('../index.ts', import.meta.url));
const tsx = createRequire(import.meta.url).resolve('tsx');

it('uses the delegated child on the default Core CLI path without adding child privileges', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ocean-delegation-entry-'));
  const requests: Array<{
    tools?: Array<{ function: { name: string } }>;
    messages: Array<{ role: string; content?: string }>;
  }> = [];
  const provider = createServer(async (incoming, reply) => {
    try {
      let bytes = '';
      for await (const part of incoming) bytes += part;
      const request = JSON.parse(bytes);
      requests.push(request);
      const user = request.messages.findLast((message: { role: string }) => message.role === 'user')?.content;
      const hasResult = request.messages.some((message: { role: string }) => message.role === 'tool');
      const delegated = user === 'delegate the fixture' && !hasResult &&
        request.tools?.some((tool: { function: { name: string } }) => tool.function.name === 'delegate_task');
      const delta = delegated
        ? { role: 'assistant', tool_calls: [{
            index: 0, id: 'delegate-fixture', type: 'function',
            function: { name: 'delegate_task', arguments: '{"agent":"review","task":"inspect one file"}' },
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
    const env = {
      ...process.env, HOME: root, USERPROFILE: root, OCEAN_AGENT_CORE: '',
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
    expect(requests[0].tools?.map(tool => tool.function.name)).toEqual(expect.arrayContaining(['delegate_task', 'file_read', 'bash']));
    expect(requests[1].tools?.map(tool => tool.function.name)).toEqual(['file_read']);
    expect(requests[2].messages.some(message => message.role === 'tool' && message.content?.includes('child-proof'))).toBe(true);
    const session = await new SessionStore(join(root, '.ocean', 'sessions')).list(root);
    expect(session.filter(record => record.subagent)).toMatchObject([
      { subagent: { agent: 'review', status: 'succeeded', toolCallId: 'delegate-fixture' } },
    ]);

    const omitted = await invoke('--tools', '');
    expect(JSON.parse(omitted.stdout)).toMatchObject({ status: 'succeeded', text: 'no-delegation' });
    expect(requests).toHaveLength(4);
    expect(requests[3].tools ?? []).toEqual([]);

    await expect(invoke('--tools', 'delegate_task', '--deny-tool', 'delegate_task')).rejects.toMatchObject({
      code: 1, stdout: expect.stringContaining('denied by policy'),
    });
    expect(requests).toHaveLength(5);
  } finally {
    provider.closeAllConnections();
    await new Promise<void>(resolve => provider.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
}, 25000);
