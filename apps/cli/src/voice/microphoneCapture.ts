import { spawn, type ChildProcessByStdio } from 'node:child_process';
import type { Readable } from 'node:stream';

const MIN_BYTES = 3200;
const MAX_BYTES = 960000; // 30 seconds, 16 kHz mono signed PCM16 LE
type Recorder = ChildProcessByStdio<null, Readable, Readable>;
type SpawnRecorder = (command: string, args: string[]) => Recorder;
const spawnRecorder: SpawnRecorder = (command, args) =>
  spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'], shell: false });

export function recorderCommand(platform: NodeJS.Platform): { command: string; args: string[] } {
  // Reference voice.ts uses ALSA on Linux and SoX on macOS when native capture
  // is unavailable. Ocean does not bundle the reference native addon.
  if (platform === 'linux') return { command: 'arecord', args: ['-q', '-f', 'S16_LE', '-r', '16000', '-c', '1', '-t', 'raw', '-'] };
  if (platform === 'darwin') return { command: 'rec', args: ['-q', '--buffer', '1024', '-t', 'raw', '-r', '16000', '-e', 'signed', '-b', '16', '-c', '1', '-L', '-'] };
  throw new Error('CLI microphone capture requires macOS with SoX or Linux with ALSA utils.');
}

/** Explicitly owned microphone capture; no disk files, shell, or auto restart. */
export function startMicrophoneCapture(signal: AbortSignal, launch: SpawnRecorder = spawnRecorder, platform = process.platform, onChunk?: (chunk: Buffer) => void) {
  signal.throwIfAborted();
  const { command, args } = recorderCommand(platform);
  const child = launch(command, args);
  let stopping = false, closed = false, forced = false, size = 0;
  let killTimer: ReturnType<typeof setTimeout> | undefined;
  const chunks: Buffer[] = [];
  const stop = () => {
    if (closed || stopping) return;
    stopping = true;
    killTimer = setTimeout(() => {
      if (!closed) { forced = true; child.kill('SIGKILL'); }
    }, 1000);
    killTimer.unref();
    child.kill('SIGTERM');
  };
  const deadline = setTimeout(stop, 30_000);
  deadline.unref();
  const result = new Promise<Buffer>((resolve, reject) => {
    const abort = () => { stop(); reject(new Error('Microphone capture cancelled.')); };
    const cleanup = () => {
      closed = true;
      clearTimeout(deadline);
      clearTimeout(killTimer);
      signal.removeEventListener('abort', abort);
    };
    child.stdout.on('data', (chunk: Buffer) => {
      if (stopping || signal.aborted) return;
      const take = Math.min(chunk.length, MAX_BYTES - size);
      if (take > 0) {
        const frame = Buffer.from(chunk.subarray(0, take));
        chunks.push(frame); size += take;
        onChunk?.(frame);
      }
      if (size >= MAX_BYTES) stop();
    });
    // Drain without logging potentially private device or environment details.
    child.stderr.resume();
    child.once('error', () => {
      cleanup();
      reject(new Error('Could not start microphone capture. Install SoX on macOS or ALSA utils on Linux and check microphone permissions.'));
    });
    child.once('close', (code, exitSignal) => {
      cleanup();
      if (signal.aborted) { reject(new Error('Microphone capture cancelled.')); return; }
      if (forced || !stopping || (code !== 0 && exitSignal !== 'SIGTERM')) {
        reject(new Error('Microphone capture failed. Check the recording device and permissions.')); return;
      }
      const length = size - size % 2;
      if (length < MIN_BYTES) { reject(new Error('Recording is too short. Speak for at least 0.1 seconds.')); return; }
      resolve(Buffer.concat(chunks, size).subarray(0, length));
    });
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
  });
  return { stop, result };
}

export async function transcribeCapturedPcm(pcm: Buffer, apiKey: string, signal: AbortSignal): Promise<string> {
  if (pcm.length < MIN_BYTES || pcm.length > MAX_BYTES || pcm.length % 2) throw new Error('Invalid recorded PCM.');
  signal.throwIfAborted();
  const form = new FormData();
  form.append('file', new Blob([new Uint8Array(pcm)], { type: 'application/octet-stream' }), 'audio.pcm');
  const gateway = (process.env.OCEAN_GATEWAY_URL || 'http://localhost:3000').replace(/\/$/, '');
  try {
    const response = await fetch(gateway + '/api/chat/audio/transcribe-live', {
      method: 'POST', headers: { Authorization: 'Bearer ' + apiKey }, body: form,
      signal: AbortSignal.any([signal, AbortSignal.timeout(60_000)]), redirect: 'error',
    });
    if (!response.ok) { await response.body?.cancel().catch(() => undefined); throw new Error('HTTP failure'); }
    const data = await response.json() as { success?: boolean; text?: string };
    signal.throwIfAborted();
    if (data.success !== true || typeof data.text !== 'string') throw new Error('Invalid response');
    return data.text;
  } catch {
    signal.throwIfAborted();
    throw new Error('Speech transcription failed. Check Ocean Gateway availability.');
  }
}

/** Preserve the draft and insert at its original cursor; never submit it. */
export function insertVoiceTranscript(value: string, offset: number, transcript: string) {
  const text = transcript.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').trim();
  if (!text) return { value, offset };
  const prefix = value.slice(0, offset), suffix = value.slice(offset);
  const leading = prefix && !/\s$/.test(prefix) ? ' ' : '';
  const trailing = suffix && !/^\s/.test(suffix) ? ' ' : '';
  return { value: prefix + leading + text + trailing + suffix, offset: prefix.length + leading.length + text.length };
}
