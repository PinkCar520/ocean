import { transcribeRealtimePcm, transcribeRealtimeSpeech } from './elevenlabsRealtimeSpeech';
class FakeSocket extends EventTarget {
  readyState = 1;
  bufferedAmount = 0;
  sent: any[] = [];
  close = jest.fn(() => { this.readyState = 3; this.dispatchEvent(new Event('close')); });
  send(value: string) { this.sent.push(JSON.parse(value)); }
  event(value: unknown) { this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(value) })); }
  ready() { this.event({ message_type: 'session_started', config: { model_id: 'scribe_v3_live', audio_format: 'pcm_16000' } }); }
}
const fixture = () => {
  const socket = new FakeSocket(), owner = new AbortController();
  const promise = transcribeRealtimePcm(Buffer.alloc(6400, 1), 'wss://fixture', owner.signal, () => socket as unknown as WebSocket, 100);
  return { socket, owner, promise };
};
describe('Scribe v3 Live manual commit lifecycle', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => { jest.useRealTimers(); jest.restoreAllMocks(); });
  it('waits for session_started, sends ordered audio, commits exactly once and accepts only stable transcript', async () => {
    const { socket, promise } = fixture();
    expect(socket.sent).toEqual([]);
    socket.ready();
    expect(socket.sent).toHaveLength(1);
    expect(socket.sent[0].commit).toBe(false);
    socket.event({ message_type: 'partial_transcript', text: 'draft' });
    jest.advanceTimersByTime(100);
    expect(socket.sent).toHaveLength(2);
    expect(socket.sent[1].commit).toBe(true);
    expect(Buffer.concat(socket.sent.map(part => Buffer.from(part.audio_base_64, 'base64')))).toEqual(Buffer.alloc(6400, 1));
    socket.event({ message_type: 'committed_transcript', text: ' stable ' });
    await expect(promise).resolves.toBe('stable');
    socket.event({ message_type: 'committed_transcript', text: 'late' });
    jest.runAllTimers();
    expect(socket.sent).toHaveLength(2);
    expect(socket.close).toHaveBeenCalledTimes(1);
  });
  it('fails on finalization timeout without publishing an interim', async () => {
    const { socket, promise } = fixture();
    const assertion = expect(promise).rejects.toThrow('finalization timed out');
    socket.ready();
    jest.advanceTimersByTime(100);
    socket.event({ message_type: 'partial_transcript', text: 'unconfirmed' });
    jest.advanceTimersByTime(5000);
    await assertion;
    expect(socket.close).toHaveBeenCalledTimes(1);
  });
  it('cancels during connection and ignores stale ready messages', async () => {
    const { socket, owner, promise } = fixture();
    const assertion = expect(promise).rejects.toThrow('cancelled');
    owner.abort();
    socket.ready();
    await assertion;
    expect(socket.sent).toEqual([]);
    expect(socket.close).toHaveBeenCalledTimes(1);
  });
  it('fails closed on quota error or socket close before final acknowledgement', async () => {
    for (const event of ['quota', 'close']) {
      const { socket, promise } = fixture();
      const assertion = expect(promise).rejects.toThrow('Realtime transcription');
      socket.ready();
      jest.advanceTimersByTime(100);
      socket.event({ message_type: 'partial_transcript', text: 'not final' });
      if (event === 'quota') socket.event({ message_type: 'quota_exceeded', error: 'private details' });
      else socket.dispatchEvent(new Event('close'));
      await assertion;
    }
  });
  it('rejects backpressure rather than silently dropping audio', async () => {
    const { socket, promise } = fixture();
    const assertion = expect(promise).rejects.toThrow('overloaded');
    socket.bufferedAmount = 100000;
    socket.ready();
    await assertion;
    expect(socket.sent).toEqual([]);
  });
});

it('mints only a bounded realtime token, uses it server-side and never forwards the API key to WebSocket', async () => {
  const env = process.env;
  const previous = globalThis.WebSocket;
  const socket = new FakeSocket();
  const urls: string[] = [];
  process.env = { ...env, ELEVENLABS_API_KEY: 'fixture-key', ELEVENLABS_BASE_URL: 'https://api.elevenlabs.io/v1' };
  globalThis.WebSocket = function (url: string) { urls.push(url); queueMicrotask(() => {
    socket.ready();
    socket.event({ message_type: 'committed_transcript', text: 'ok' });
  }); return socket; } as unknown as typeof WebSocket;
  const fetchMock = jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ token: 'temporary-fixture' })));
  try {
    await expect(transcribeRealtimeSpeech(Buffer.alloc(3200), new AbortController().signal)).resolves.toBe('ok');
    expect(fetchMock).toHaveBeenCalledWith('https://api.elevenlabs.io/v1/single-use-token/realtime_scribe?max_session_duration_seconds=60',
      expect.objectContaining({ method: 'POST', headers: { 'xi-api-key': 'fixture-key' }, redirect: 'error' }));
    expect(urls).toHaveLength(1);
    const url = new URL(urls[0]!);
    expect(url.protocol).toBe('wss:');
    expect(url.pathname).toBe('/v1/speech-to-text/realtime');
    expect(url.searchParams.get('token')).toBe('temporary-fixture');
    expect(url.searchParams.get('model_id')).toBe('scribe_v3_live');
    expect(url.searchParams.get('commit_strategy')).toBe('manual');
    expect(url.href).not.toContain('fixture-key');
  } finally {
    globalThis.WebSocket = previous;
    process.env = env;
    fetchMock.mockRestore();
  }
});
