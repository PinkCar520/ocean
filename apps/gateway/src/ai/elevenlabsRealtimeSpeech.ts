import { SpeechProviderUnavailableError } from './elevenlabsSpeech';

// Manual single-utterance validation path. 16 kHz mono signed PCM16 LE.
// Keep audio below the provider's automatic 36-second commit boundary.
export const REALTIME_PCM_MIN_BYTES = 3200;
export const REALTIME_PCM_MAX_BYTES = 960000;
const CHUNK_BYTES = 3200;
const READY_TIMEOUT_MS = 10000;
const FINALIZE_TIMEOUT_MS = 5000;

type SocketFactory = (url: string) => WebSocket;
export function transcribeRealtimePcm(
  pcm: Uint8Array, url: string, signal: AbortSignal,
  createSocket: SocketFactory = value => new WebSocket(value),
  chunkIntervalMs = 100,
): Promise<string> {
  signal.throwIfAborted();
  if (pcm.length < REALTIME_PCM_MIN_BYTES || pcm.length > REALTIME_PCM_MAX_BYTES || pcm.length % 2) {
    return Promise.reject(new Error('Invalid PCM16 audio length.'));
  }
  return new Promise<string>((resolve, reject) => {
    const socket = createSocket(url);
    let phase: 'connecting' | 'sending' | 'finalizing' | 'closed' = 'connecting';
    let offset = 0;
    let readyTimer: ReturnType<typeof setTimeout> | undefined;
    let sendTimer: ReturnType<typeof setTimeout> | undefined;
    let finalTimer: ReturnType<typeof setTimeout> | undefined;

    const settle = (error?: Error, text = '') => {
      if (phase === 'closed') return;
      phase = 'closed';
      clearTimeout(readyTimer);
      clearTimeout(sendTimer);
      clearTimeout(finalTimer);
      signal.removeEventListener('abort', abort);
      socket.removeEventListener('message', message);
      socket.removeEventListener('error', interrupted);
      socket.removeEventListener('close', interrupted);
      try { socket.close(); } catch { /* teardown must not mask settlement */ }
      if (error) reject(error);
      else resolve(text);
    };
    const abort = () => settle(new Error('Realtime transcription cancelled.'));
    const interrupted = () => settle(new Error('Realtime transcription connection interrupted.'));
    const send = () => {
      if (phase !== 'sending') return;
      if (signal.aborted) { abort(); return; }
      if (socket.readyState !== 1 || socket.bufferedAmount > 64 * 1024) {
        settle(new Error('Realtime transcription connection overloaded.'));
        return;
      }
      const end = Math.min(offset + CHUNK_BYTES, pcm.length);
      const commit = end === pcm.length;
      // Enter finalizing BEFORE the final send to reject duplicate commits and
      // accept only the provider's explicit committed_transcript acknowledgement.
      if (commit) {
        phase = 'finalizing';
        finalTimer = setTimeout(() => settle(new Error('Realtime transcription finalization timed out.')), FINALIZE_TIMEOUT_MS);
      }
      try {
        socket.send(JSON.stringify({
          message_type: 'input_audio_chunk',
          audio_base_64: Buffer.from(pcm.subarray(offset, end)).toString('base64'),
          commit,
          sample_rate: 16000,
        }));
      } catch { interrupted(); return; }
      offset = end;
      if (!commit && phase === 'sending') sendTimer = setTimeout(send, chunkIntervalMs);
    };
    function message(event: MessageEvent) {
      if (phase === 'closed') return;
      if (signal.aborted) { abort(); return; }
      let payload: { message_type?: string; text?: unknown; config?: { model_id?: unknown; audio_format?: unknown } };
      try {
        if (typeof event.data !== 'string' || event.data.length > 256 * 1024) throw new Error();
        payload = JSON.parse(event.data);
        if (!payload || typeof payload !== 'object') throw new Error();
      } catch {
        settle(new Error('Invalid realtime transcription message.'));
        return;
      }
      switch (payload.message_type) {
        case 'session_started':
          if (phase !== 'connecting' || payload.config?.model_id !== 'scribe_v3_live' || payload.config?.audio_format !== 'pcm_16000') {
            settle(new Error('Unexpected realtime transcription session.'));
            return;
          }
          clearTimeout(readyTimer);
          phase = 'sending';
          send();
          return;
        case 'partial_transcript':
          // Interim text is intentionally never promoted on close or timeout.
          if (typeof payload.text !== 'string') settle(new Error('Invalid partial transcript.'));
          return;
        case 'committed_transcript':
          if (phase !== 'finalizing' || typeof payload.text !== 'string') {
            settle(new Error('Unexpected committed transcript.'));
            return;
          }
          settle(undefined, payload.text.trim());
          return;
        case 'warning':
          return;
        default:
          // All documented error events (auth/quota/invalid input/throttle etc.)
          // and unknown protocol messages fail closed; no provider body is exposed.
          settle(new Error('Realtime transcription provider failed.'));
      }
    }
    socket.addEventListener('message', message);
    socket.addEventListener('error', interrupted);
    socket.addEventListener('close', interrupted);
    signal.addEventListener('abort', abort, { once: true });
    readyTimer = setTimeout(() => settle(new Error('Realtime transcription connection timed out.')), READY_TIMEOUT_MS);
    if (signal.aborted) abort();
  });
}

/** Mint a single-use realtime_scribe token. Server replay retains it; an explicit
 * authenticated browser opt-in may receive it. The API key never leaves Gateway. */
export async function createRealtimeSpeechToken(signal: AbortSignal): Promise<{ token: string; endpoint: string }> {
  signal.throwIfAborted();
  const apiKey = process.env.ELEVENLABS_API_KEY?.trim();
  if (!apiKey) throw new SpeechProviderUnavailableError();
  const base = new URL((process.env.ELEVENLABS_BASE_URL || 'https://api.elevenlabs.io/v1').replace(/\/+$/, ''));
  if (base.protocol !== 'https:' || base.username || base.password || base.search || base.hash) throw new Error('Invalid speech provider endpoint.');
  const tokenSignal = AbortSignal.any([signal, AbortSignal.timeout(10000)]);
  const response = await fetch(base.href + '/single-use-token/realtime_scribe?max_session_duration_seconds=60', {
    method: 'POST', headers: { 'xi-api-key': apiKey }, redirect: 'error', signal: tokenSignal,
  });
  if (!response.ok) { await response.body?.cancel().catch(() => undefined); throw new Error('Realtime speech authorization failed.'); }
  const result = await response.json();
  tokenSignal.throwIfAborted();
  if (typeof result?.token !== 'string' || !result.token || result.token.length > 4096) throw new Error('Invalid realtime speech authorization.');
  const url = new URL(base.href + '/speech-to-text/realtime');
  url.protocol = 'wss:';
  return { token: result.token, endpoint: url.href };
}

export async function transcribeRealtimeSpeech(pcm: Uint8Array, signal: AbortSignal): Promise<string> {
  signal.throwIfAborted();
  if (pcm.length < REALTIME_PCM_MIN_BYTES || pcm.length > REALTIME_PCM_MAX_BYTES || pcm.length % 2) {
    throw new Error('Invalid PCM16 audio length.');
  }
  const { token, endpoint } = await createRealtimeSpeechToken(signal);
  const url = new URL(endpoint);
  url.search = new URLSearchParams({ model_id: 'scribe_v3_live', audio_format: 'pcm_16000',
    commit_strategy: 'manual', token }).toString();
  return transcribeRealtimePcm(pcm, url.href, signal);
}

/** Process-local issuance budget; production multi-instance quotas need a shared store. */
export class RealtimeSpeechTokenBudget {
  private entries: Array<{ userId: string; at: number }> = [];
  take(userId: string, now = Date.now()): boolean {
    this.entries = this.entries.filter(entry => now - entry.at < 15 * 60_000);
    if (this.entries.length >= 120 || this.entries.filter(entry => entry.userId === userId).length >= 30 ||
        this.entries.filter(entry => entry.userId === userId && now - entry.at < 60_000).length >= 6) return false;
    this.entries.push({ userId, at: now });
    return true;
  }
}

