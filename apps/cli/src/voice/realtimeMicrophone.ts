import { startMicrophoneCapture } from './microphoneCapture.js';

const FRAME_BYTES = 3200;
const MAX_BYTES = 960000;
type Socket = Pick<WebSocket, 'readyState' | 'bufferedAmount' | 'send' | 'close' | 'addEventListener' | 'removeEventListener'>;
type Capture = (signal: AbortSignal, onChunk: (chunk: Buffer) => void) => ReturnType<typeof startMicrophoneCapture>;
interface Callbacks {
  onReady(stop: () => void): void;
  onPartial(text: string): void;
  onFinalizing(): void;
}

/** Gateway owns the provider credential and shared issuance budget. A disabled
 * route explicitly selects the existing recorded path before any audio capture. */
export async function requestCliVoiceSession(apiKey: string, signal: AbortSignal): Promise<string | undefined> {
  const gateway = (process.env.OCEAN_GATEWAY_URL || 'http://localhost:3000').replace(/\/$/, '');
  try {
    signal.throwIfAborted();
    const response = await fetch(gateway + '/api/chat/audio/realtime-cli-session', {
      method: 'POST', headers: { Authorization: 'Bearer ' + apiKey },
      signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]), redirect: 'error',
    });
    if (!response.ok) { await response.body?.cancel().catch(() => undefined); throw new Error(); }
    const data = await response.json();
    signal.throwIfAborted();
    if (data?.mode === 'recorded') return undefined;
    if (data?.mode === 'realtime' && typeof data.token === 'string' && data.token && data.token.length <= 4096) return data.token;
    throw new Error();
  } catch {
    signal.throwIfAborted();
    throw new Error('Voice session authorization failed. Check Ocean Gateway availability.');
  }
}

/** One explicitly owned utterance. Start capture only after provider readiness;
 * send audio as it arrives, not after recorder exit. Never promote interim text. */
export function streamMicrophoneTranscript(
  token: string, signal: AbortSignal, callbacks: Callbacks,
  connect: (url: string) => Socket = url => new WebSocket(url),
  capture: Capture = (owner, onChunk) => startMicrophoneCapture(owner, undefined, undefined, onChunk),
): Promise<string> {
  signal.throwIfAborted();
  const url = new URL('wss://api.elevenlabs.io/v1/speech-to-text/realtime');
  url.search = new URLSearchParams({ model_id: 'scribe_v3_live', audio_format: 'pcm_16000',
    commit_strategy: 'manual', keepalive_interval_ms: '1000', token }).toString();
  return new Promise<string>((resolve, reject) => {
    let socket: Socket;
    try { socket = connect(url.href); } catch { reject(new Error('Realtime voice connection failed.')); return; }
    const recorder = new AbortController();
    let phase: 'connecting' | 'recording' | 'finalizing' | 'closed' = 'connecting';
    let timer: ReturnType<typeof setTimeout> | undefined;
    let pending = Buffer.alloc(0), size = 0;
    let stopCapture: (() => void) | undefined;
    function settle(error?: Error, text = '') {
      if (phase === 'closed') return;
      phase = 'closed';
      clearTimeout(timer);
      pending = Buffer.alloc(0);
      signal.removeEventListener('abort', cancel);
      socket.removeEventListener('message', message as EventListener);
      socket.removeEventListener('error', interrupted);
      socket.removeEventListener('close', interrupted);
      recorder.abort();
      try { socket.close(); } catch { /* teardown must not mask settlement */ }
      if (error) reject(error); else resolve(text);
    }
    function cancel() { settle(new Error('Voice input cancelled.')); }
    function interrupted() { settle(new Error('Realtime voice connection interrupted.')); }
    function send(frame: Buffer, commit: boolean): boolean {
      if (signal.aborted || socket.readyState !== 1 || socket.bufferedAmount > 64 * 1024) { interrupted(); return false; }
      try {
        socket.send(JSON.stringify({ message_type: 'input_audio_chunk', audio_base_64: frame.toString('base64'), sample_rate: 16000, commit }));
        return true;
      } catch { interrupted(); return false; }
    }
    function push(chunk: Buffer) {
      if (phase !== 'recording' || !chunk.length) return;
      if (chunk.length > MAX_BYTES - size) { settle(new Error('Invalid microphone frame.')); return; }
      size += chunk.length;
      pending = Buffer.concat([pending, chunk]);
      // Keep one last frame for a single explicit manual commit. Handles odd
      // byte boundaries from stdout without sending half of a PCM16 sample.
      while (pending.length > FRAME_BYTES) {
        const frame = pending.subarray(0, FRAME_BYTES);
        pending = pending.subarray(FRAME_BYTES);
        if (!send(frame, false)) return;
      }
    }
    function finish() {
      if (phase !== 'recording') return;
      if (size < FRAME_BYTES || size % 2) { settle(new Error('Invalid or too short microphone capture.')); return; }
      phase = 'finalizing';
      clearTimeout(timer);
      timer = setTimeout(() => settle(new Error('Realtime voice finalization timed out.')), 5000);
      const last = Buffer.alloc(FRAME_BYTES);
      pending.copy(last);
      pending = Buffer.alloc(0);
      if (send(last, true)) callbacks.onFinalizing();
    }
    function message(event: Event) {
      if (phase === 'closed' || signal.aborted) return;
      let payload: { message_type?: string; text?: unknown; config?: { model_id?: string; audio_format?: string } };
      try {
        const data = (event as MessageEvent).data;
        if (typeof data !== 'string' || data.length > 256 * 1024) throw new Error();
        payload = JSON.parse(data);
        if (!payload || typeof payload !== 'object') throw new Error();
      } catch { settle(new Error('Invalid realtime voice message.')); return; }
      if (payload.message_type === 'session_started') {
        if (phase !== 'connecting' || payload.config?.model_id !== 'scribe_v3_live' || payload.config.audio_format !== 'pcm_16000') {
          settle(new Error('Unexpected realtime voice session.')); return;
        }
        phase = 'recording';
        clearTimeout(timer);
        timer = setTimeout(() => {
          stopCapture?.();
          // Recorder has a one-second forced kill; retain an independent bound.
          timer = setTimeout(() => settle(new Error('Microphone stop timed out.')), 2000);
        }, 30_000);
        try {
          const mic = capture(recorder.signal, push);
          stopCapture = mic.stop;
          void mic.result.then(finish, error => settle(error instanceof Error ? error : new Error('Microphone capture failed.')));
          callbacks.onReady(mic.stop);
        } catch { settle(new Error('Microphone capture failed.')); }
      } else if (payload.message_type === 'partial_transcript' && typeof payload.text === 'string' && phase !== 'connecting') {
        if (phase === 'recording') callbacks.onPartial(payload.text.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, ' ').slice(0, 300));
      } else if (payload.message_type === 'committed_transcript' && typeof payload.text === 'string' && phase === 'finalizing') {
        settle(undefined, payload.text.trim());
      } else if (payload.message_type !== 'warning') {
        settle(new Error('Realtime voice provider failed.'));
      }
    }
    socket.addEventListener('message', message as EventListener);
    socket.addEventListener('error', interrupted);
    socket.addEventListener('close', interrupted);
    signal.addEventListener('abort', cancel, { once: true });
    timer = setTimeout(() => settle(new Error('Realtime voice connection timed out.')), 10_000);
    if (signal.aborted) cancel();
  });
}
