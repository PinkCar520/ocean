/** Server-owned ElevenLabs transcription adapter. No chat-provider fallback. */
export const MAX_SPEECH_AUDIO_BYTES = 24 * 1024 * 1024;
import type { SpeechAudioInput } from '@ocean/core';
import { SpeechProviderFailure, speechHttpFailure } from './elevenlabsDiagnostics';
export type SpeechAudio = SpeechAudioInput;
export class SpeechProviderUnavailableError extends Error {
  constructor() { super('Speech provider is not configured.'); }
}
export async function transcribeSpeech(audio: SpeechAudio, signal?: AbortSignal): Promise<string> {
  signal?.throwIfAborted();
  const apiKey = process.env.ELEVENLABS_API_KEY?.trim();
  if (!apiKey) throw new SpeechProviderUnavailableError();
  const baseURL = (process.env.ELEVENLABS_BASE_URL || 'https://api.elevenlabs.io/v1').replace(/\/+$/, '');
  const extension = /\.(wav|mp3|m4a|mp4|webm|ogg|flac)$/i.exec(audio.filename)?.[0] ?? '.webm';
  const form = new FormData();
  form.append('file', new Blob([audio.bytes], { type: audio.mediaType || 'audio/webm' }), `audio${extension.toLowerCase()}`);
  form.append('model_id', process.env.ELEVENLABS_STT_MODEL || 'scribe_v3');
  form.append('tag_audio_events', 'false');
  form.append('timestamps_granularity', 'none');
  const deadline = AbortSignal.timeout(80_000);
  const response = await fetch(`${baseURL}/speech-to-text`, {
    method: 'POST', headers: { 'xi-api-key': apiKey }, body: form,
    redirect: 'error', signal: signal ? AbortSignal.any([deadline, signal]) : deadline,
  });
  if (!response.ok) throw new Error('Speech provider rejected transcription.');
  const result = await response.json();
  signal?.throwIfAborted();
  if (typeof result?.text !== 'string') throw new Error('Invalid transcription response.');
  return result.text.trim();
}

// The HTTP dialogue stream is for settled text. v4 Turbo requires its own
// realtime WebSocket protocol and must not be substituted on this route.
export const MAX_SPEECH_TEXT_LENGTH = 2000;
export async function synthesizeSpeech(text: string, signal: AbortSignal): Promise<ReadableStream<Uint8Array>> {
  signal.throwIfAborted();
  if (!text.trim() || text.length > MAX_SPEECH_TEXT_LENGTH) throw new Error('Invalid speech text.');
  const apiKey = process.env.ELEVENLABS_API_KEY?.trim();
  const voiceId = process.env.ELEVENLABS_VOICE_ID?.trim();
  if (!apiKey || !voiceId) throw new SpeechProviderUnavailableError();
  const baseURL = (process.env.ELEVENLABS_BASE_URL || 'https://api.elevenlabs.io/v1').replace(/\/+$/, '');
  const response = await fetch(`${baseURL}/text-to-dialogue/stream?output_format=mp3_44100_128`, {
    method: 'POST', redirect: 'error',
    headers: { 'xi-api-key': apiKey, 'Content-Type': 'application/json', Accept: 'audio/mpeg' },
    body: JSON.stringify({ model_id: 'eleven_v4', inputs: [{ text, voice_id: voiceId }] }),
    signal,
  });
  if (!response.ok) throw await speechHttpFailure(response);
  if (!response.body || !response.headers.get('content-type')?.toLowerCase().startsWith('audio/mpeg')) {
    await response.body?.cancel().catch(() => undefined);
    throw new SpeechProviderFailure('Speech provider failed.', 'http_unexpected_audio_content');
  }
  if (signal.aborted) {
    await response.body.cancel().catch(() => undefined);
    signal.throwIfAborted();
  }
  return response.body;
}
