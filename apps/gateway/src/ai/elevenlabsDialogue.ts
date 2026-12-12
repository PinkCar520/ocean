import { MAX_SPEECH_AUDIO_BYTES, MAX_SPEECH_TEXT_LENGTH, SpeechProviderUnavailableError } from './elevenlabsSpeech';
import { SpeechProviderFailure, speechErrorCode } from './elevenlabsDiagnostics';

const MAX_BUFFER_BYTES = 1024 * 1024;
const MAX_FRAME_CHARS = 512 * 1024;
const READY_TIMEOUT_MS = 10000;
const AUDIO_TIMEOUT_MS = 30000;
type SocketFactory = (url: string) => WebSocket;
import type { SpeechTextSource } from '@ocean/core';
export type { SpeechTextSource } from '@ocean/core';

/** Separate Text to Dialogue protocol, not the legacy TTS socket.
 * One fixed voice, one text turn (settled or incrementally supplied). Never replay a paid turn after failure.
 * A successful stream requires explicit is_final, not merely a socket close. */
export function synthesizeRealtimeSpeech(text: string | SpeechTextSource, signal: AbortSignal,
  createSocket: SocketFactory = url => new WebSocket(url)): ReadableStream<Uint8Array> {
  signal.throwIfAborted();
  if (typeof text === 'string' && (!text.trim() || text.length > MAX_SPEECH_TEXT_LENGTH)) throw new Error('Invalid speech text.');
  const key = process.env.ELEVENLABS_API_KEY?.trim();
  const voice = process.env.ELEVENLABS_VOICE_ID?.trim();
  if (!key || !voice) throw new SpeechProviderUnavailableError();
  // The native socket registers credentials in its first JSON message.
  // Only connect to the official service; never place the key in a URL.
  const base = (process.env.ELEVENLABS_BASE_URL || 'https://api.elevenlabs.io/v1').replace(/\/+$/, '');
  if (base !== 'https://api.elevenlabs.io/v1') throw new SpeechProviderUnavailableError();
  const url = 'wss://api.elevenlabs.io/v1/text-to-dialogue/stream-input?model_id=eleven_v4_turbo&output_format=mp3_44100_128';
  let dispose: (() => void) | undefined;
  return new ReadableStream<Uint8Array>({
    start(controller) {
      const socket = createSocket(url);
      let phase: 'connecting' | 'sending' | 'draining' | 'closed' = 'connecting';
      const sourceOwner = new AbortController();
      let total = 0;
      let deadline: ReturnType<typeof setTimeout> | undefined;
      function cleanup() {
        if (phase === 'closed') return false;
        phase = 'closed';
        clearTimeout(deadline);
        sourceOwner.abort();
        signal.removeEventListener('abort', abort);
        socket.removeEventListener('open', opened);
        socket.removeEventListener('message', message);
        socket.removeEventListener('error', interrupted);
        socket.removeEventListener('close', interrupted);
        try { socket.close(); } catch { /* do not mask original failure */ }
        return true;
      }
      dispose = () => { cleanup(); };
      function fail(diagnostic = 'ws_invalid_frame_or_input') { if (cleanup()) controller.error(new SpeechProviderFailure('Realtime speech provider failed.', diagnostic)); }
      function abort() { if (cleanup()) controller.error(new Error('Realtime speech cancelled.')); }
      function interrupted(event: Event) {
        if (event.type === 'close') {
          const close = event as CloseEvent;
          const code = Number.isInteger(close.code) && close.code >= 1000 && close.code <= 4999 ? close.code : 0;
          fail('ws_close_' + code + ':' + speechErrorCode(close.reason));
        } else {
          fail(phase === 'connecting' ? 'ws_handshake_error' : 'ws_transport_error');
        }
      }
      function refreshDeadline() {
        clearTimeout(deadline);
        deadline = setTimeout(() => fail('ws_audio_timeout'), AUDIO_TIMEOUT_MS);
      }
      function opened() {
        if (phase !== 'connecting') return;
        if (signal.aborted) { abort(); return; }
        if (socket.readyState !== 1) { fail(); return; }
        try {
          socket.send(JSON.stringify({ voices: [voice], xi_api_key: key }));
          phase = 'sending';
          refreshDeadline();
          if (typeof text === 'string') {
            sendText(text);
            finishInput();
          } else {
            void feed(text);
          }
        } catch { fail(); }
      }
      function sendText(value: string) {
        if (phase !== 'sending' || signal.aborted || socket.readyState !== 1 || socket.bufferedAmount > 64 * 1024) throw new Error();
        const points = Array.from(value);
        for (let i = 0; i < points.length; i += 500) {
          if (socket.bufferedAmount > 64 * 1024) throw new Error();
          socket.send(JSON.stringify({ inputs: [{ text: points.slice(i, i + 500).join(''), voice_id: voice }] }));
        }
      }
      function finishInput() {
        if (phase !== 'sending') return;
        phase = 'draining';
        refreshDeadline();
        socket.send(JSON.stringify({ close_socket: true }));
      }
      async function feed(source: SpeechTextSource) {
        let count = 0, nonempty = false, pending = '';
        try {
          for await (const delta of source(sourceOwner.signal)) {
            if (sourceOwner.signal.aborted) return;
            if (typeof delta !== 'string') throw new Error();
            count += delta.length;
            if (count > MAX_SPEECH_TEXT_LENGTH) throw new Error();
            if (!delta) continue;
            nonempty ||= !!delta.trim();
            pending += delta;
            // Avoid splitting surrogate pairs at an upstream delta boundary.
            const last = pending.charCodeAt(pending.length - 1);
            const split = last >= 0xd800 && last <= 0xdbff ? pending.length - 1 : pending.length;
            // Batch tiny tokens, while allowing complete phrases to flow immediately.
            if (split >= 80 || /[.!?。！？；;\n]/.test(pending.slice(0, split))) {
              sendText(pending.slice(0, split));
              pending = pending.slice(split);
              refreshDeadline();
            }
          }
          if (sourceOwner.signal.aborted) return;
          if (!nonempty) throw new Error();
          if (pending) sendText(pending);
          finishInput();
        } catch { fail(); }
      }
      function message(event: MessageEvent) {
        if (phase === 'closed') return;
        if (signal.aborted) { abort(); return; }
        try {
          if ((phase !== 'sending' && phase !== 'draining') || typeof event.data !== 'string' || event.data.length > MAX_FRAME_CHARS) throw new Error();
          const value = JSON.parse(event.data);
          if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
          if (value.error != null) { fail('ws_provider_error:' + speechErrorCode(value)); return; }
          if (value.audio != null && value.audio !== '') {
            if (typeof value.audio !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(value.audio) || value.audio.length % 4 !== 0) throw new Error();
            const bytes = Buffer.from(value.audio, 'base64');
            if (!bytes.length || bytes.toString('base64') !== value.audio) throw new Error();
            total += bytes.length;
            if (total > MAX_SPEECH_AUDIO_BYTES || bytes.length > (controller.desiredSize ?? 0)) throw new Error();
            controller.enqueue(bytes);
            refreshDeadline();
          } else if (value.audio != null && value.audio !== '') throw new Error();
          if (value.is_final === true) {
            if (phase !== 'draining' || !total) throw new Error();
            if (cleanup()) controller.close();
          } else if (value.is_final_audio_for_turn === true) {
            // MP3 encoder can still have bytes pending after a turn marker.
            refreshDeadline();
          } else if (typeof value.audio !== 'string' || !value.audio) {
            throw new Error();
          }
        } catch { fail(); }
      }
      socket.addEventListener('open', opened);
      socket.addEventListener('message', message);
      socket.addEventListener('error', interrupted);
      socket.addEventListener('close', interrupted);
      signal.addEventListener('abort', abort, { once: true });
      deadline = setTimeout(() => fail('ws_ready_timeout'), READY_TIMEOUT_MS);
      if (signal.aborted) abort();
    },
    cancel() { dispose?.(); },
  }, { highWaterMark: MAX_BUFFER_BYTES, size: chunk => chunk.byteLength });
}
