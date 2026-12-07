import { Command } from 'commander';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { registerTaskCommands } from './tasks.js';

vi.mock('../utils/auth.js', () => ({ resolveApiKey: async () => 'fixture-key' }));
afterEach(() => vi.unstubAllGlobals());

describe('background task model selection', () => {
  it.each([
    { args: ['tasks', 'start', 'prompt', '--model', 'explicit-provider'] },
    { args: ['--model', 'explicit-provider', 'tasks', 'start', 'prompt'] },
  ])('passes the global or subcommand model to the Gateway ($args)', async ({ args }) => {
    const request = vi.fn(async () => ({ ok: false, status: 418 }));
    vi.stubGlobal('fetch', request);
    const program = new Command().option('-m, --model <model>', 'Model to use');
    registerTaskCommands(program);
    await expect(program.parseAsync(args, { from: 'user' })).rejects.toThrow('HTTP 418');
    expect(request).toHaveBeenCalledOnce();
    expect(request).toHaveBeenCalledWith(expect.stringContaining('/api/runs'), expect.objectContaining({
      method: 'POST', body: expect.any(String),
    }));
    const init = request.mock.calls[0] as unknown as [string, { body: string }];
    expect(JSON.parse(init[1].body)).toMatchObject({ input: 'prompt', priority: 'background',
      metadata: { nonInteractive: true, modelId: 'explicit-provider' } });
  });
});
