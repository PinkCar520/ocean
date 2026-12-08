import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { speechProvider } from '../src/ai/speech.provider';

const enabled = process.env.OCEAN_LIVE_SPEECH_EVAL === '1';
const live = enabled ? describe : describe.skip;
const prompt = 'Hello, I am Ocean. I can help you review your project. 你好，我可以帮你检查项目。';

// No provider response, key, voice ID, token, or generated audio is logged.
async function checked<T>(stage: string, action: () => Promise<T>): Promise<T> {
  try { return await action(); }
  catch { throw new Error(stage + ' failed; inspect provider permissions, model availability and quota.'); }
}

function fixture(name: string) {
  return readFileSync(join(process.env.RUNNER_TEMP || '', name));
}

function assertTranscript(text: string) {
  const words = new Set(text.toLowerCase().match(/[a-z]+/g) || []);
  const matches = ['ocean', 'blue', 'sky', 'clear'].filter(word => words.has(word));
  // Independent known phrase, not merely a nonempty provider response.
  expect(matches.length >= 3 && words.has('ocean')).toBe(true);
}

async function decodeAudio(stream: ReadableStream<Uint8Array>) {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.length;
      if (bytes > 2 * 1024 * 1024) throw new Error('Speech output exceeds test limit');
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
  expect(bytes > 256).toBe(true);
  const decoded = spawnSync('ffmpeg', [
    '-nostdin', '-v', 'error', '-xerror', '-f', 'mp3', '-i', 'pipe:0',
    '-ac', '1', '-ar', '16000', '-f', 's16le', 'pipe:1',
  ], { input: Buffer.concat(chunks), timeout: 10_000, maxBuffer: 2 * 1024 * 1024,
    env: { PATH: process.env.PATH || '/usr/bin:/bin' } });
  expect(decoded.status === 0).toBe(true);
  const pcm = decoded.stdout;
  expect(pcm.length >= 8000 && pcm.length % 2 === 0).toBe(true);
  let peak = 0;
  for (let i = 0; i < pcm.length; i += 2) peak = Math.max(peak, Math.abs(pcm.readInt16LE(i)));
  expect(peak > 100).toBe(true);
}

live('real ElevenLabs provider adapter acceptance (explicit paid opt-in)', () => {
  beforeAll(() => {
    if (!process.env.ELEVENLABS_API_KEY?.trim() || !process.env.ELEVENLABS_VOICE_ID?.trim()) {
      throw new Error('Missing ELEVENLABS_API_KEY or ELEVENLABS_VOICE_ID configuration');
    }
    if (process.env.ELEVENLABS_BASE_URL !== 'https://api.elevenlabs.io/v1' ||
        process.env.ELEVENLABS_STT_MODEL !== 'scribe_v3') {
      throw new Error('Unexpected real speech provider configuration');
    }
    if (process.env.ELEVENLABS_VOICE_ID.trim() !== '9lHjugDhwqoxA5MhX0az') {
      throw new Error('Configured voice does not match the approved acceptance voice');
    }
  });
  it('recorded STT recognizes independent known speech', async () => {
    const text = await checked('Recorded STT', () => speechProvider.transcribe({
      bytes: new Uint8Array(fixture('ocean-speech.wav')), filename: 'fixture.wav', mediaType: 'audio/wav',
    }, AbortSignal.timeout(40_000)));
    assertTranscript(text);
  }, 45_000);
  it('realtime STT obtains token and commits PCM transcription', async () => {
    const text = await checked('Realtime STT', () => speechProvider.transcribePcm(
      new Uint8Array(fixture('ocean-speech.pcm')), AbortSignal.timeout(30_000)));
    assertTranscript(text);
  }, 35_000);
  it('settled Eleven v4 TTS produces decodable non-silent audio', async () => {
    await checked('Eleven v4 TTS', async () => decodeAudio(await speechProvider.synthesize(
      prompt, AbortSignal.timeout(40_000))));
  }, 50_000);
  it('Eleven v4 Turbo realtime dialogue produces decodable non-silent audio', async () => {
    await checked('Eleven v4 Turbo TTS', async () => decodeAudio(speechProvider.synthesizeRealtime(
      prompt, AbortSignal.timeout(45_000))));
  }, 55_000);
});
