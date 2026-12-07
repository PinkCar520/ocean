import type { ChatTransport } from './chat-host';

const MAX_TEXT = 20_000;
const MAX_PART = 2000;
const MAX_AUDIO = 24 * 1024 * 1024;
const PLAYBACK_TIMEOUT_MS = 180_000;

/** Only visible assistant text is eligible. Do not read reasoning/tool payloads. */
export function messageSpeechText(message: { role?: string; content?: unknown; parts?: unknown }): string {
  if (message.role !== 'assistant') return '';
  return (Array.isArray(message.parts)
    ? message.parts.filter(part => part?.type === 'text' && typeof part.text === 'string').map(part => part.text).join('\n')
    : typeof message.content === 'string' ? message.content : '').trim();
}

export function splitSpeechText(text: string): string[] {
  if (!text.trim() || text.length > MAX_TEXT) throw new Error('Speech text is empty or too long.');
  const parts: string[] = [];
  let remaining = text;
  while (remaining.length > MAX_PART) {
    let end = MAX_PART;
    const boundary = remaining.slice(0, end).search(/\s\S{0,200}$/);
    if (boundary >= 1800) end = boundary + 1;
    // Do not split a UTF-16 surrogate pair.
    const last = remaining.charCodeAt(end - 1);
    if (last >= 0xd800 && last <= 0xdbff) end--;
    parts.push(remaining.slice(0, end));
    remaining = remaining.slice(end);
  }
  if (remaining.length) parts.push(remaining);
  return parts;
}

/** Complete one bounded MP3 response before playing. A failed/truncated
 * response is not presented as a complete clip. No retry or vendor fallback. */
async function fetchAudio(text: string, fetcher: ChatTransport['fetch'], signal: AbortSignal): Promise<Blob> {
  signal.throwIfAborted();
  const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(130_000)]);
  const response = await fetcher('/api/chat/audio/synthesize', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text }), signal: requestSignal,
  });
  if (!response.ok || !response.body || !response.headers.get('content-type')?.toLowerCase().startsWith('audio/mpeg')) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error('Speech synthesis failed.');
  }
  const reader = response.body.getReader();
  const chunks: ArrayBuffer[] = [];
  let total = 0;
  try {
    while (true) {
      requestSignal.throwIfAborted();
      const next = await reader.read();
      requestSignal.throwIfAborted();
      if (next.done) break;
      total += next.value.byteLength;
      if (total > MAX_AUDIO) throw new Error('Speech audio exceeds the limit.');
      const owned = new Uint8Array(next.value.byteLength);
      owned.set(next.value);
      chunks.push(owned.buffer);
    }
    if (!total) throw new Error('Speech audio is empty.');
    return new Blob(chunks, { type: 'audio/mpeg' });
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

export function playSpeechBlob(blob: Blob, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  const audio = new Audio();
  const url = URL.createObjectURL(blob);
  return new Promise<void>((resolve, reject) => {
    let closed = false;
    const timer = setTimeout(() => finish(new Error('Speech playback timed out.')), PLAYBACK_TIMEOUT_MS);
    function finish(error?: Error) {
      if (closed) return;
      closed = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      audio.removeEventListener('ended', ended);
      audio.removeEventListener('error', failed);
      try {
        audio.pause();
        audio.removeAttribute('src');
        audio.load();
      } catch { /* Host teardown failure must not strand the playback owner. */ }
      try { URL.revokeObjectURL(url); } catch { /* best-effort browser cleanup */ }
      if (error) reject(error);
      else resolve();
    }
    function abort() { finish(new Error('Speech playback cancelled.')); }
    function ended() { finish(); }
    function failed() { finish(new Error('Speech playback failed.')); }
    audio.addEventListener('ended', ended);
    audio.addEventListener('error', failed);
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) { abort(); return; }
    try {
      audio.src = url;
      void audio.play().catch(failed);
    } catch { failed(); }
  });
}

export async function readMessageAloud(text: string, fetcher: ChatTransport['fetch'], signal: AbortSignal,
  play = playSpeechBlob): Promise<void> {
  for (const part of splitSpeechText(text)) {
    signal.throwIfAborted();
    if (!part.trim()) continue;
    const audio = await fetchAudio(part, fetcher, signal);
    signal.throwIfAborted();
    await play(audio, signal);
    signal.throwIfAborted();
  }
}
