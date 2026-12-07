import { describe, expect, it, vi } from 'vitest';
import { requestCliVoiceSession, streamMicrophoneTranscript } from './realtimeMicrophone.js';

class FixtureSocket extends EventTarget {
  readyState = 1;
  bufferedAmount = 0;
  send = vi.fn((_text: string) => {});
  close = vi.fn();
  message(payload: object) { this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(payload) })); }
}
function fixture() {
  const socket = new FixtureSocket();
  const owner = new AbortController();
  let feed!: (chunk: Buffer) => void;
  let finish!: (value: Buffer) => void;
  let captureSignal!: AbortSignal;
  const result = new Promise<Buffer>(resolve => { finish = resolve; });
  const stop = vi.fn(() => finish(Buffer.alloc(6400)));
  const capture = vi.fn((signal: AbortSignal, push: (chunk: Buffer) => void) => {
    captureSignal = signal; feed = push; return { stop, result };
  });
  const callbacks = { onReady: vi.fn(), onPartial: vi.fn(), onFinalizing: vi.fn() };
  const pending = streamMicrophoneTranscript('fixture', owner.signal, callbacks, () => socket, capture);
  const ready = () => socket.message({ message_type: 'session_started', config: { model_id: 'scribe_v3_live', audio_format: 'pcm_16000' } });
  return { socket, owner, callbacks, capture, stop, pending, ready,
    feed: (buf: Buffer) => feed(buf), captureAborted: () => captureSignal.aborted };
}
describe('CLI live microphone protocol', () => {
  it('streams before stop, aligns split bytes, emits partial separately, commits once', async () => {
    const f = fixture();
    expect(f.capture).not.toHaveBeenCalled();
    f.ready();
    expect(f.callbacks.onReady).toHaveBeenCalledWith(f.stop);
    f.feed(Buffer.alloc(3201, 1));
    expect(f.socket.send).toHaveBeenCalledTimes(1);
    f.feed(Buffer.alloc(3199, 2));
    f.socket.message({ message_type: 'partial_transcript', text: 'interim\u001b' });
    expect(f.callbacks.onPartial).toHaveBeenCalledWith('interim ');
    f.stop(); await Promise.resolve();
    expect(f.callbacks.onFinalizing).toHaveBeenCalledTimes(1);
    const frames = f.socket.send.mock.calls.map(([value]) => JSON.parse(value));
    expect(frames.map(x => x.commit)).toEqual([false, true]);
    expect(frames.map(x => Buffer.from(x.audio_base_64, 'base64').length)).toEqual([3200, 3200]);
    f.socket.message({ message_type: 'committed_transcript', text: ' final ' });
    await expect(f.pending).resolves.toBe('final');
    expect(f.captureAborted()).toBe(true);
    expect(f.socket.close).toHaveBeenCalledTimes(1);
  });
  it('cancels the recorder and rejects without promoting partials on interruption', async () => {
    const f = fixture(); f.ready(); f.feed(Buffer.alloc(6400));
    f.socket.message({ message_type: 'partial_transcript', text: 'not final' });
    const rejection = expect(f.pending).rejects.toThrow('interrupted');
    f.socket.dispatchEvent(new Event('close'));
    await rejection;
    expect(f.captureAborted()).toBe(true);
    f.socket.message({ message_type: 'committed_transcript', text: 'stale' });
    expect(f.socket.close).toHaveBeenCalledTimes(1);
  });
  it('rejects overload and an early unsolicited final', async () => {
    const f = fixture(); f.ready(); f.socket.bufferedAmount = 65537;
    const failed = expect(f.pending).rejects.toThrow('interrupted');
    f.feed(Buffer.alloc(6400)); await failed;
    const g = fixture(); g.ready();
    const early = expect(g.pending).rejects.toThrow('provider failed');
    g.socket.message({ message_type: 'committed_transcript', text: 'early' }); await early;
  });
  it('aborts before readiness without launching the microphone', async () => {
    const f = fixture();
    const failed = expect(f.pending).rejects.toThrow('cancelled');
    f.owner.abort(); f.ready(); await failed;
    expect(f.capture).not.toHaveBeenCalled();
  });
});
describe('CLI live token negotiation', () => {
  it('only selects recorded mode on an explicit response, never after token failure', async () => {
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => new Response(JSON.stringify({ mode: 'recorded' })));
    vi.stubGlobal('fetch', fetchMock);
    try {
      const signal = new AbortController().signal;
      await expect(requestCliVoiceSession('ocean-key', signal)).resolves.toBeUndefined();
      expect(fetchMock.mock.calls[0][0]).toContain('/api/chat/audio/realtime-cli-session');
      expect(fetchMock.mock.calls[0][1]).toMatchObject({ redirect: 'error', headers: { Authorization: 'Bearer ocean-key' } });
      fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ mode: 'realtime', token: 'short-lived' })));
      await expect(requestCliVoiceSession('ocean-key', signal)).resolves.toBe('short-lived');
      fetchMock.mockResolvedValueOnce(new Response('{}', { status: 429 }));
      await expect(requestCliVoiceSession('ocean-key', signal)).rejects.toThrow('authorization failed');
      expect(fetchMock).toHaveBeenCalledTimes(3);
    } finally { vi.unstubAllGlobals(); }
  });
});
