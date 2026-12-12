import { Command } from 'commander';
import { PassThrough } from 'node:stream';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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


it('sends bounded raw PCM to the authenticated realtime Gateway consumer', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ocean-pcm-'));
  const file = join(dir, 'sample.pcm');
  const output = new PassThrough();
  const chunks: Buffer[] = [];
  output.on('data', chunk => chunks.push(Buffer.from(chunk)));
  const fetchMock = vi.fn(async () => new Response(JSON.stringify({ success: true, text: 'confirmed transcript' })));
  vi.stubGlobal('fetch', fetchMock);
  try {
    await writeFile(file, Buffer.alloc(3200, 1));
    const program = new Command();
    registerVoiceCommands(program, output);
    await program.parseAsync(['voice', 'transcribe-live', file], { from: 'user' });
    expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining('/api/chat/audio/transcribe-live'), expect.objectContaining({
      headers: { Authorization: 'Bearer ocean_sk_fixture' }, body: expect.any(FormData), signal: expect.any(AbortSignal),
    }));
    const [, options] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    const uploaded = (options.body as FormData).get('file') as File;
    expect(uploaded.name).toBe('audio.pcm');
    expect(Buffer.from(await uploaded.arrayBuffer())).toEqual(Buffer.alloc(3200, 1));
    expect(Buffer.concat(chunks).toString()).toBe('confirmed transcript\n');
  } finally {
    vi.unstubAllGlobals();
    await rm(dir, { recursive: true, force: true });
  }
});


it('selects the Turbo mode on the existing authenticated audio consumer', async () => {
  const output = new PassThrough();
  const chunks: Buffer[] = [];
  output.on('data', chunk => chunks.push(Buffer.from(chunk)));
  const fetchMock = vi.fn(async () => new Response(new Uint8Array([7,8]), { headers: { 'Content-Type': 'audio/mpeg' } }));
  vi.stubGlobal('fetch', fetchMock);
  try {
    const program = new Command();
    registerVoiceCommands(program, output);
    await program.parseAsync(['voice','synthesize','hello','--realtime'], { from: 'user' });
    expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining('/api/chat/audio/synthesize'), expect.objectContaining({
      body: JSON.stringify({ text: 'hello', mode: 'realtime' }), signal: expect.any(AbortSignal),
    }));
    expect(Buffer.concat(chunks)).toEqual(Buffer.from([7,8]));
  } finally { vi.unstubAllGlobals(); }
});

it('streams an explicitly selected owned Run using the shared binary output path', async () => {
  const output = new PassThrough();
  const chunks: Buffer[] = []; output.on('data', chunk => chunks.push(Buffer.from(chunk)));
  const fetchMock = vi.fn(async () => new Response(new Uint8Array([4,5]), { headers: { 'Content-Type': 'audio/mpeg' } }));
  vi.stubGlobal('fetch', fetchMock);
  try {
    const program = new Command(); registerVoiceCommands(program, output);
    await program.parseAsync(['voice','read-run','run_1'], { from: 'user' });
    expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining('/api/chat/audio/read-run'), expect.objectContaining({
      headers: { Authorization: 'Bearer ocean_sk_fixture', 'Content-Type': 'application/json' },
      body: JSON.stringify({ runId: 'run_1' }), redirect: 'error', signal: expect.any(AbortSignal),
    }));
    expect(Buffer.concat(chunks)).toEqual(Buffer.from([4,5]));
  } finally { vi.unstubAllGlobals(); }
});
