import { Command } from 'commander';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { registerVoiceCommands } from './voice.js';
vi.mock('../utils/auth.js', () => ({ resolveApiKey: vi.fn(async () => 'ocean_sk_fixture') }));

describe('voice synthesize', () => {
  afterEach(() => vi.unstubAllGlobals());
  it('streams MP3 bytes to the consumer with authenticated Gateway transport', async () => {
    const output = new PassThrough();
    const chunks: Buffer[] = [];
    output.on('data', chunk => chunks.push(Buffer.from(chunk)));
    const fetchMock = vi.fn(async () => new Response(new Uint8Array([1,2,3]), { headers: { 'Content-Type': 'audio/mpeg' } }));
    vi.stubGlobal('fetch', fetchMock);
    const program = new Command();
    registerVoiceCommands(program, output);
    await program.parseAsync(['voice', 'synthesize', 'hello'], { from: 'user' });
    expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining('/api/chat/audio/synthesize'), expect.objectContaining({
      headers: { Authorization: 'Bearer ocean_sk_fixture', 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'hello' }), signal: expect.any(AbortSignal),
    }));
    expect(Buffer.concat(chunks)).toEqual(Buffer.from([1,2,3]));
  });
  it('rejects oversized input before contacting Gateway', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const program = new Command();
    registerVoiceCommands(program, new PassThrough());
    await expect(program.parseAsync(['voice', 'synthesize', 'x'.repeat(2001)], { from: 'user' })).rejects.toThrow('at most 2000');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
