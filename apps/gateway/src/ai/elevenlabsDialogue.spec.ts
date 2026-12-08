import { synthesizeRealtimeSpeech } from './elevenlabsDialogue';
class FakeSocket extends EventTarget {
  readyState = 1;
  sent: any[] = [];
  close = jest.fn(() => { this.readyState = 3; this.dispatchEvent(new Event('close')); });
  send(value: string) { this.sent.push(JSON.parse(value)); }
  open() { this.dispatchEvent(new Event('open')); }
  message(value: unknown) { this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(value) })); }
}
describe('Eleven v4 Turbo dialogue lifecycle', () => {
  const env = process.env;
  beforeEach(() => { jest.useFakeTimers(); process.env = { ...env, ELEVENLABS_API_KEY: 'fixture-key', ELEVENLABS_VOICE_ID: 'fixed-voice', ELEVENLABS_BASE_URL: 'https://api.elevenlabs.io/v1' }; });
  afterEach(() => { jest.useRealTimers(); process.env = env; });
  function fixture(text = 'Hello') {
    const socket = new FakeSocket(), owner = new AbortController();
    const factory = jest.fn((_url: string) => socket as unknown as WebSocket);
    const reader = synthesizeRealtimeSpeech(text, owner.signal, factory).getReader();
    return { socket, owner, factory, reader };
  }
  it('registers one server voice, sends exact text and flushes once, then streams audio until session final', async () => {
    const text = '你好🙂 '.repeat(200);
    const { socket, factory, reader } = fixture(text);
    expect(socket.sent).toEqual([]);
    expect(factory).toHaveBeenCalledWith('wss://api.elevenlabs.io/v1/text-to-dialogue/stream-input?model_id=eleven_v4_turbo&output_format=mp3_44100_128');
    socket.open();
    expect(socket.sent[0]).toEqual({ voices: ['fixed-voice'], xi_api_key: 'fixture-key' });
    expect(socket.sent.slice(1,-1).flatMap(frame => frame.inputs).map(input => input.text).join('')).toBe(text);
    expect(socket.sent.at(-1)).toEqual({ close_socket: true });
    socket.message({ audio: 'AQI=' });
    expect(Buffer.from((await reader.read()).value!)).toEqual(Buffer.from([1,2]));
    socket.message({ is_final_audio_for_turn: true });
    expect(socket.close).not.toHaveBeenCalled();
    socket.message({ audio: 'Aw==', is_final: true });
    expect(Buffer.from((await reader.read()).value!)).toEqual(Buffer.from([3]));
    expect(await reader.read()).toEqual({ done: true, value: undefined });
    expect(socket.close).toHaveBeenCalledTimes(1);
  });
  it('fails on premature close instead of reporting a successful truncated stream', async () => {
    const { socket, reader } = fixture();
    socket.open(); socket.message({ audio: 'AQ==' });
    expect((await reader.read()).done).toBe(false);
    socket.dispatchEvent(new Event('close'));
    await expect(reader.read()).rejects.toThrow('Realtime speech provider failed');
  });
  it('rejects provider errors without exposing payload and without replay', async () => {
    const { socket, reader, factory } = fixture();
    socket.open(); socket.message({ error: 'private details' });
    await expect(reader.read()).rejects.toThrow('Realtime speech provider failed');
    expect(socket.close).toHaveBeenCalledTimes(1);
    expect(factory).toHaveBeenCalledTimes(1);
  });
  it('classifies safe vendor code and handshake failure without exposing private detail', async () => {
    const a = fixture();
    a.socket.open(); a.socket.message({ error: 'private payload', code: 'voice_access_denied' });
    await expect(a.reader.read()).rejects.toMatchObject({ message: 'Realtime speech provider failed.', diagnostic: 'ws_provider_error:voice_access_denied' });
    const b = fixture();
    b.socket.dispatchEvent(new Event('error'));
    await expect(b.reader.read()).rejects.toMatchObject({ diagnostic: 'ws_handshake_error' });
    const c = fixture();
    c.socket.open(); c.socket.message({ error: 'secret-value' });
    await expect(c.reader.read()).rejects.toMatchObject({ diagnostic: 'ws_provider_error:unknown' });
  });
  it('cancels before ready and ignores stale events', async () => {
    const { socket, owner, reader } = fixture();
    owner.abort(); socket.open();
    await expect(reader.read()).rejects.toThrow('cancelled');
    expect(socket.sent).toEqual([]);
    expect(socket.close).toHaveBeenCalledTimes(1);
  });
  it('enforces bounded receive queue, deadline and explicit nonempty final', async () => {
    const a = fixture(); a.socket.open();
    for(let i=0;i<5;i++) a.socket.message({ audio: Buffer.alloc(256*1024).toString('base64') });
    await expect(a.reader.read()).rejects.toThrow('provider failed');
    const b = fixture(); b.socket.open(); jest.advanceTimersByTime(30000);
    await expect(b.reader.read()).rejects.toThrow('provider failed');
    const c = fixture(); c.socket.open(); c.socket.message({ is_final: true });
    await expect(c.reader.read()).rejects.toThrow('provider failed');
  });
  it('does not contact vendor without a configured voice or with an alternate endpoint', () => {
    const factory = jest.fn();
    delete process.env.ELEVENLABS_VOICE_ID;
    expect(() => synthesizeRealtimeSpeech('hello', new AbortController().signal, factory)).toThrow('not configured');
    process.env.ELEVENLABS_VOICE_ID = 'fixed-voice';
    process.env.ELEVENLABS_BASE_URL = 'https://other.invalid/v1';
    expect(() => synthesizeRealtimeSpeech('hello', new AbortController().signal, factory)).toThrow('not configured');
    expect(factory).not.toHaveBeenCalled();
  });
});

describe('Turbo incremental source', () => {
  const env = process.env;
  beforeEach(() => { process.env = { ...env, ELEVENLABS_API_KEY: 'fixture-key', ELEVENLABS_VOICE_ID: 'fixed-voice', ELEVENLABS_BASE_URL: 'https://api.elevenlabs.io/v1' }; });
  afterEach(() => { process.env = env; });
  it('sends phrases and receives audio before the Agent finishes, then commits once', async () => {
    const socket = new FakeSocket();
    let next!: () => void;
    const barrier = new Promise<void>(resolve => { next = resolve; });
    const reader = synthesizeRealtimeSpeech(async function* () {
      yield 'First sentence.';
      await barrier;
      yield ' A high surrogate \ud83d';
      yield '\ude00 done.';
    }, new AbortController().signal, () => socket as unknown as WebSocket).getReader();
    socket.open();
    await new Promise(resolve => setImmediate(resolve));
    expect(socket.sent[1]).toEqual({ inputs: [{ text: 'First sentence.', voice_id: 'fixed-voice' }] });
    expect(socket.sent.some(frame => frame.close_socket)).toBe(false);
    socket.message({ audio: 'AQ==' });
    expect(Buffer.from((await reader.read()).value!)).toEqual(Buffer.from([1]));
    next(); await new Promise(resolve => setImmediate(resolve));
    expect(socket.sent.slice(1,-1).flatMap(frame => frame.inputs).map(input => input.text).join('')).toBe('First sentence. A high surrogate 😀 done.');
    expect(socket.sent.filter(frame => frame.close_socket)).toHaveLength(1);
    socket.message({ audio: 'Ag==', is_final: true });
    expect(Buffer.from((await reader.read()).value!)).toEqual(Buffer.from([2]));
    expect((await reader.read()).done).toBe(true);
  });
  it('cancels upstream on premature provider final', async () => {
    const socket = new FakeSocket();
    let sourceSignal!: AbortSignal;
    const reader = synthesizeRealtimeSpeech(async function* (signal) {
      sourceSignal = signal;
      yield 'Already spoken.';
      await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
    }, new AbortController().signal, () => socket as unknown as WebSocket).getReader();
    socket.open(); await new Promise(resolve => setImmediate(resolve));
    socket.message({ audio: 'AQ==', is_final: true });
    await expect(reader.read()).rejects.toThrow('provider failed');
    expect(sourceSignal.aborted).toBe(true);
    expect(socket.sent.some(frame => frame.close_socket)).toBe(false);
  });
});
