/** One microphone utterance; no interim promotion or automatic paid replay. */
const CHUNK = 1600;
const MAX_SAMPLES = 30 * 16000;
const WORKLET = `
class OceanPcmCapture extends AudioWorkletProcessor {
  constructor() {
    super(); this.buffer = new Int16Array(1600); this.used = 0; this.finished = false;
    this.port.onmessage = e => {
      if (e.data !== 'finish' || this.finished) return;
      this.finished = true;
      const pcm = this.buffer.slice(0, this.used);
      this.port.postMessage({ type: 'finish', pcm }, [pcm.buffer]);
    };
  }
  process(inputs) {
    if (this.finished) return false;
    const channels = inputs[0];
    if (!channels || !channels.length) return true;
    for (let i = 0; i < channels[0].length; i++) {
      let value = 0;
      for (const ch of channels) value += ch[i];
      value = Math.max(-1, Math.min(1, value / channels.length));
      this.buffer[this.used++] = value < 0 ? value * 32768 : value * 32767;
      if (this.used === 1600) {
        const pcm = this.buffer; this.buffer = new Int16Array(1600); this.used = 0;
        this.port.postMessage({ type: 'chunk', pcm }, [pcm.buffer]);
      }
    }
    return true;
  }
}
registerProcessor('ocean-pcm-capture', OceanPcmCapture);
`;
export function encodePcm16(samples: Int16Array): string {
  const data = new DataView(new ArrayBuffer(samples.length * 2));
  let bytes = '';
  for (let i = 0; i < samples.length; i++) data.setInt16(i * 2, samples[i], true);
  for (const value of new Uint8Array(data.buffer)) bytes += String.fromCharCode(value);
  return btoa(bytes);
}
export interface LiveDictationCallbacks {
  onReady: () => void;
  onPartial: (text: string) => void;
  onFinalizing: () => void;
  onFinal: (text: string) => void;
  onError: (error: Error) => void;
  onLevel: (level: number) => void;
}
type LiveSocket = Pick<WebSocket, 'readyState' | 'bufferedAmount' | 'send' | 'close' | 'addEventListener' | 'removeEventListener'>;
export function createLiveTranscriptSession(socket: LiveSocket, signal: AbortSignal, callbacks: LiveDictationCallbacks) {
  let phase: 'connecting' | 'recording' | 'finalizing' | 'closed' = 'connecting';
  let samples = 0;
  let pending = new Int16Array(0);
  let timer: ReturnType<typeof setTimeout> | undefined;
  function close() {
    if (phase === 'closed') return false;
    phase = 'closed'; clearTimeout(timer);
    signal.removeEventListener('abort', cancel);
    socket.removeEventListener('message', message as EventListener);
    socket.removeEventListener('error', interrupted);
    socket.removeEventListener('close', interrupted);
    try { socket.close(); } catch { /* already closed */ }
    return true;
  }
  function cancel() { close(); }
  function fail(error: Error) { if (close()) callbacks.onError(error); }
  function interrupted() { fail(new Error('Voice connection interrupted.')); }
  function send(pcm: Int16Array, commit: boolean) {
    if (socket.readyState !== 1 || socket.bufferedAmount > 64 * 1024) { interrupted(); return false; }
    try {
      socket.send(JSON.stringify({ message_type: 'input_audio_chunk', audio_base_64: encodePcm16(pcm), sample_rate: 16000, commit }));
      return true;
    } catch { interrupted(); return false; }
  }
  function finish() {
    if (phase !== 'recording') return;
    if (!samples) { if (close()) callbacks.onFinal(''); return; }
    phase = 'finalizing'; clearTimeout(timer);
    callbacks.onFinalizing();
    timer = setTimeout(() => fail(new Error('Voice finalization timed out.')), 5000);
    const last = new Int16Array(Math.max(CHUNK, pending.length));
    last.set(pending); pending = new Int16Array(0);
    send(last, true);
  }
  function push(pcm: Int16Array) {
    if (phase !== 'recording' || !pcm.length) return;
    if (pcm.length > CHUNK) { fail(new Error('Invalid microphone frame.')); return; }
    const accepted = pcm.subarray(0, MAX_SAMPLES - samples);
    if (!accepted.length) { finish(); return; }
    if (pending.length && !send(pending, false)) return;
    pending = new Int16Array(accepted);
    samples += accepted.length;
    if (samples >= MAX_SAMPLES) finish();
  }
  function message(event: MessageEvent) {
    if (phase === 'closed' || signal.aborted) return;
    let payload: { message_type?: string; text?: unknown; config?: { model_id?: string; audio_format?: string } };
    try {
      if (typeof event.data !== 'string' || event.data.length > 256 * 1024) throw new Error();
      payload = JSON.parse(event.data);
      if (!payload || typeof payload !== 'object') throw new Error();
    } catch { fail(new Error('Invalid voice message.')); return; }
    if (payload.message_type === 'session_started') {
      if (phase !== 'connecting' || payload.config?.model_id !== 'scribe_v3_live' || payload.config.audio_format !== 'pcm_16000') {
        fail(new Error('Unexpected voice session.')); return;
      }
      phase = 'recording'; clearTimeout(timer);
      timer = setTimeout(finish, 30_000);
      try { callbacks.onReady(); } catch { fail(new Error('Microphone capture failed.')); }
    } else if (payload.message_type === 'partial_transcript' && typeof payload.text === 'string' && phase !== 'connecting') {
      callbacks.onPartial(payload.text);
    } else if (payload.message_type === 'committed_transcript' && typeof payload.text === 'string' && phase === 'finalizing') {
      if (close()) callbacks.onFinal(payload.text.trim());
    } else if (payload.message_type !== 'warning') {
      fail(new Error('Voice provider failed.'));
    }
  }
  socket.addEventListener('message', message as EventListener);
  socket.addEventListener('error', interrupted);
  socket.addEventListener('close', interrupted);
  signal.addEventListener('abort', cancel, { once: true });
  timer = setTimeout(() => fail(new Error('Voice connection timed out.')), 10000);
  if (signal.aborted) cancel();
  return { push, finish, cancel };
}
/** The hook owns microphone tracks; this adapter owns graph and socket. */
export async function startLiveMicrophone(stream: MediaStream, token: string, signal: AbortSignal, callbacks: LiveDictationCallbacks) {
  signal.throwIfAborted();
  const audio = new AudioContext({ sampleRate: 16000 });
  let source: MediaStreamAudioSourceNode | undefined;
  let processor: AudioWorkletNode | undefined;
  let session: ReturnType<typeof createLiveTranscriptSession> | undefined;
  let closed = false, finishing = false;
  let flushTimer: ReturnType<typeof setTimeout> | undefined;
  function cleanup() {
    if (closed) return;
    closed = true; clearTimeout(flushTimer);
    signal.removeEventListener('abort', cleanup);
    session?.cancel();
    if (processor) { processor.port.onmessage = null; processor.port.close(); processor.disconnect(); }
    source?.disconnect();
    void audio.close().catch(() => undefined);
  }
  const fail = (error: Error) => { if (!closed) { cleanup(); callbacks.onError(error); } };
  signal.addEventListener('abort', cleanup, { once: true });
  try {
    if (audio.sampleRate !== 16000 || !audio.audioWorklet) throw new Error('Realtime audio capture is unavailable.');
    const module = URL.createObjectURL(new Blob([WORKLET], { type: 'application/javascript' }));
    try { await audio.audioWorklet.addModule(module); } finally { URL.revokeObjectURL(module); }
    signal.throwIfAborted();
    await audio.resume(); signal.throwIfAborted();
    source = audio.createMediaStreamSource(stream);
    processor = new AudioWorkletNode(audio, 'ocean-pcm-capture', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] });
    const url = new URL('wss://api.elevenlabs.io/v1/speech-to-text/realtime');
    url.search = new URLSearchParams({ model_id: 'scribe_v3_live', audio_format: 'pcm_16000', commit_strategy: 'manual',
      keepalive_interval_ms: '1000', token }).toString();
    const socket = new WebSocket(url);
    session = createLiveTranscriptSession(socket, signal, {
      ...callbacks,
      onReady: () => {
        if (closed) return;
        source!.connect(processor!); processor!.connect(audio.destination);
        callbacks.onReady();
      },
      onFinalizing: () => {
        if (closed) return;
        source?.disconnect(); callbacks.onFinalizing();
      },
      onFinal: text => { if (!closed) { cleanup(); callbacks.onFinal(text); } },
      onError: fail,
    });
    processor.port.onmessage = ({ data }) => {
      if (closed || !(data?.pcm instanceof Int16Array)) return;
      if (data.type !== 'chunk' && data.type !== 'finish') return;
      let peak = 0;
      for (const value of data.pcm) peak = Math.max(peak, Math.abs(value));
      callbacks.onLevel(Math.min(255, Math.round(peak / 128)));
      session?.push(data.pcm);
      if (data.type === 'finish') { clearTimeout(flushTimer); session?.finish(); }
    };
    return {
      finish() {
        if (closed || finishing) return;
        finishing = true;
        flushTimer = setTimeout(() => fail(new Error('Microphone flush timed out.')), 1000);
        processor!.port.postMessage('finish');
      },
      cancel: cleanup,
    };
  } catch (error) { cleanup(); throw error; }
}
