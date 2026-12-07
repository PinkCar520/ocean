/** Server-owned ElevenLabs transcription adapter. No chat-provider fallback. */
export const MAX_SPEECH_AUDIO_BYTES = 24 * 1024 * 1024;
export interface SpeechAudio {
  bytes: Uint8Array<ArrayBuffer>;
  filename: string;
  mediaType: string;
}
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
