import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import { insertVoiceTranscript, recorderCommand, startMicrophoneCapture, transcribeCapturedPcm } from './microphoneCapture.js';

function fixture() {
  const child = Object.assign(new EventEmitter(), {
    stdout: new PassThrough(), stderr: new PassThrough(), kill: vi.fn(() => true),
  });
  const launch = vi.fn(() => child as unknown as ReturnType<NonNullable<Parameters<typeof startMicrophoneCapture>[1]>>);
  return { child, launch };
}

describe('CLI microphone owner', () => {
  it('uses explicit raw PCM commands and rejects unsupported platforms', () => {
    expect(recorderCommand('linux').args).toContain('S16_LE');
    expect(recorderCommand('darwin').args).toContain('-L');
    expect(() => recorderCommand('win32')).toThrow('requires macOS');
  });
  it('stops once and retains bounded PCM without writing a file', async () => {
    const { child, launch } = fixture();
    const owner = startMicrophoneCapture(new AbortController().signal, launch, 'linux');
    child.stdout.write(Buffer.alloc(960004, 1));
    owner.stop();
    expect(child.kill).toHaveBeenCalledTimes(1);
    child.emit('close', null, 'SIGTERM');
    expect((await owner.result).length).toBe(960000);
  });
  it('discards cancelled audio and rejects unexpected recorder exit', async () => {
    const { child, launch } = fixture();
    const controller = new AbortController();
    const owner = startMicrophoneCapture(controller.signal, launch, 'linux');
    child.stdout.write(Buffer.alloc(3200));
    controller.abort();
    child.emit('close', null, 'SIGTERM');
    await expect(owner.result).rejects.toThrow('cancelled');
    const failed = fixture();
    const next = startMicrophoneCapture(new AbortController().signal, failed.launch, 'linux');
    failed.child.emit('close', 1, null);
    await expect(next.result).rejects.toThrow('capture failed');
  });
  it('rejects a short recording and preserves draft around the cursor', async () => {
    const { child, launch } = fixture();
    const owner = startMicrophoneCapture(new AbortController().signal, launch, 'darwin');
    child.stdout.write(Buffer.alloc(10));
    owner.stop(); child.emit('close', 0, null);
    await expect(owner.result).rejects.toThrow('too short');
    expect(insertVoiceTranscript('before后面', 6, '  中文\u001b ')).toEqual({ value: 'before 中文 后面', offset: 9 });
    expect(insertVoiceTranscript('draft', 2, ' ')).toEqual({ value: 'draft', offset: 2 });
  });
  it('reuses authenticated PCM endpoint without following redirects', async () => {
    const fetchMock = vi.fn(async (_url: string, _options: RequestInit) => new Response(JSON.stringify({ success: true, text: 'voice' })));
    vi.stubGlobal('fetch', fetchMock);
    try {
      expect(await transcribeCapturedPcm(Buffer.alloc(3200), 'fixture', new AbortController().signal)).toBe('voice');
      const [url, options] = fetchMock.mock.calls[0];
      expect(url).toContain('/api/chat/audio/transcribe-live');
      expect(options.headers).toEqual({ Authorization: 'Bearer fixture' });
      expect(options.redirect).toBe('error');
      expect((options.body as FormData).get('file')).toBeInstanceOf(Blob);
    } finally { vi.unstubAllGlobals(); }
  });
});
