import type { Command } from 'commander';
import { open } from 'node:fs/promises';
import { basename, extname } from 'node:path';
import { resolveApiKey } from '../utils/auth.js';
import { Readable, type Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const MAX_AUDIO_BYTES = 24 * 1024 * 1024;
const audioTypes: Record<string, string> = {
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.mp4': 'audio/mp4',
  '.webm': 'audio/webm',
  '.ogg': 'audio/ogg',
  '.flac': 'audio/flac',
};

export function registerVoiceCommands(program: Command, output: Writable = process.stdout): void {
  const voice = program.command('voice').description('Speech transcription and synthesis through Ocean Gateway');
  voice.command('transcribe').argument('<file>').action(async (file: string) => {
      const apiKey = await resolveApiKey();
      if (!apiKey) throw new Error('Audio transcription requires authentication. Run ocean login first.');
      const type = audioTypes[extname(file).toLowerCase()];
      if (!type) throw new Error('Unsupported audio file extension.');

      const handle = await open(file, 'r');
      let data: Uint8Array<ArrayBuffer>;
      try {
        const info = await handle.stat();
        if (!info.isFile() || info.size < 1 || info.size > MAX_AUDIO_BYTES) {
          throw new Error('Audio must be a non-empty file smaller than 24 MiB.');
        }
        const buffer = new Uint8Array(info.size + 1);
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
        if (bytesRead !== info.size) throw new Error('Audio file changed while reading it.');
        data = buffer.subarray(0, bytesRead);
      } finally {
        await handle.close();
      }

      const form = new FormData();
      form.append('file', new Blob([data], { type }), basename(file));
      const gateway = (process.env.OCEAN_GATEWAY_URL || 'http://localhost:3000').replace(/\/$/, '');
      const response = await fetch(`${gateway}/api/chat/audio/transcribe`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}`, 'x-api-key': apiKey },
        body: form,
        signal: AbortSignal.timeout(90_000),
      });
      if (!response.ok) throw new Error(`Audio transcription failed: HTTP ${response.status}`);
      const result = await response.json() as { success?: boolean; text?: string };
      if (result.success !== true || typeof result.text !== 'string') throw new Error('Invalid transcription response.');
      process.stdout.write(result.text.endsWith('\n') ? result.text : `${result.text}\n`);
    });
  voice.command('transcribe-live').description('Validate Scribe v3 Live with a 0.1–30 second raw PCM16 LE mono 16 kHz file')
    .argument('<file>').action(async (file: string) => {
      if (extname(file).toLowerCase() !== '.pcm') throw new Error('Expected a raw PCM16 LE .pcm file.');
      const handle = await open(file, 'r');
      let data: Uint8Array<ArrayBuffer>;
      try {
        const info = await handle.stat();
        if (!info.isFile() || info.size < 3200 || info.size > 960000 || info.size % 2) {
          throw new Error('Expected 0.1–30 seconds of 16 kHz mono PCM16 LE.');
        }
        const buffer = new Uint8Array(info.size + 1);
        let offset = 0;
        while (offset < buffer.length) {
          const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset);
          if (!bytesRead) break;
          offset += bytesRead;
        }
        if (offset !== info.size) throw new Error('Audio file changed while reading it.');
        data = buffer.subarray(0, offset);
      } finally { await handle.close(); }
      const apiKey = await resolveApiKey();
      if (!apiKey) throw new Error('Audio transcription requires authentication. Run ocean login first.');
      const owner = new AbortController();
      const signal = AbortSignal.any([owner.signal, AbortSignal.timeout(60_000)]);
      const interrupt = () => owner.abort();
      process.once('SIGINT', interrupt);
      try {
        const gateway = (process.env.OCEAN_GATEWAY_URL || 'http://localhost:3000').replace(/\/$/, '');
        const form = new FormData();
        form.append('file', new Blob([data], { type: 'application/octet-stream' }), 'audio.pcm');
        const response = await fetch(`${gateway}/api/chat/audio/transcribe-live`, {
          method: 'POST', headers: { Authorization: `Bearer ${apiKey}` }, body: form, signal,
        });
        if (!response.ok) throw new Error(`Realtime audio transcription failed: HTTP ${response.status}`);
        const result = await response.json();
        signal.throwIfAborted();
        if (result?.success !== true || typeof result.text !== 'string') throw new Error('Invalid transcription response.');
        output.write(result.text.endsWith('\n') ? result.text : result.text + '\n');
      } finally {
        owner.abort();
        process.removeListener('SIGINT', interrupt);
      }
    });
  voice.command('synthesize').description('Stream MP3 to stdout (redirect to a file or audio player)')
    .argument('<text>').option('--realtime', 'Use Eleven v4 Turbo WebSocket output').action(async (text: string, options: { realtime?: boolean }) => {
      if (!text.trim() || text.length > 2000) throw new Error('Speech text must be non-empty and at most 2000 characters.');
      await streamSpeechOutput('/api/chat/audio/synthesize', options.realtime ? { text, mode: 'realtime' } : { text }, output);
    });
  voice.command('read-run').description('Stream an owned Run answer through Eleven v4 Turbo to stdout')
    .argument('<runId>').action(async (runId: string) => {
      if (!/^[a-zA-Z0-9_-]{1,128}$/.test(runId)) throw new Error('Invalid Run id.');
      await streamSpeechOutput('/api/chat/audio/read-run', { runId }, output);
    });
}

async function streamSpeechOutput(path: string, payload: Record<string, unknown>, output: Writable) {
  if (output === process.stdout && process.stdout.isTTY) throw new Error('Redirect MP3 output to a file or audio player.');
  const apiKey = await resolveApiKey();
  if (!apiKey) throw new Error('Speech synthesis requires authentication. Run ocean login first.');
  const gateway = (process.env.OCEAN_GATEWAY_URL || 'http://localhost:3000').replace(/\/$/, '');
  const controller = new AbortController();
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(130_000)]);
  const interrupt = () => controller.abort();
  process.once('SIGINT', interrupt);
  try {
    const response = await fetch(`${gateway}${path}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload), signal, redirect: 'error',
    });
    if (!response.ok || !response.body || !response.headers.get('content-type')?.startsWith('audio/mpeg')) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error(`Speech synthesis failed: HTTP ${response.status}`);
    }
    const reader = response.body.getReader();
    async function* chunks() {
      let bytes = 0;
      try {
        while (true) {
          signal.throwIfAborted();
          const next = await reader.read();
          if (next.done) {
            if (!bytes) throw new Error('Empty speech output.');
            return;
          }
          bytes += next.value.byteLength;
          if (bytes > MAX_AUDIO_BYTES) throw new Error('Speech output too large.');
          yield next.value;
        }
      } finally {
        await reader.cancel().catch(() => undefined);
        reader.releaseLock();
      }
    }
    await pipeline(Readable.from(chunks()), output, { end: false, signal });
  } finally {
    controller.abort();
    process.removeListener('SIGINT', interrupt);
  }
}
