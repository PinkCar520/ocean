import { closeSync, mkdtempSync, openSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createBufferedWriter, type BufferedWriter } from './bufferedWriter.js';
import { currentDiagnosticScope } from './sessionScope.js';
import { currentApiAttempt } from './logging.js';

// Explicit launcher opt-in only. Separate local artifact: never send content
// to the OTLP exporter, metadata debug tail, bundle or diagnostic model prompt.
// No URL, HTTP headers or provider error objects are accepted.
const MAX_CONTENT_SIZE = 60 * 1024;
const MAX_CAPTURE_BYTES = 8 * 1024 * 1024;
export function truncateContent(
  content: string,
  maxSize: number = MAX_CONTENT_SIZE,
): { content: string; truncated: boolean } {
  if (content.length <= maxSize) {
    return { content, truncated: false }
  }

  return {
    content:
      content.slice(0, maxSize) +
      '\n\n[TRUNCATED - Content exceeds 60KB limit]',
    truncated: true,
  }
}


type Capture = { fd: number; path: string; bytes: number; writer: BufferedWriter; stopped: boolean };
let capture: Capture | undefined;
export function enableContentCapture(): string | undefined {
  if (capture) return capture.path;
  try {
    const path = join(mkdtempSync(join(tmpdir(), 'ocean-sensitive-diagnostics-')), 'content.jsonl');
    const fd = openSync(path, 'wx', 0o600);
    const state: Capture = { fd, path, bytes: 0, stopped: false, writer: createBufferedWriter({ maxBufferSize: 64, maxBufferBytes: 64 * 1024, flushIntervalMs: 1000, writeFn(content) {
      try {
        const buffer = Buffer.from(content);
        let offset = 0;
        while (offset < buffer.length) {
          const count = writeSync(fd, buffer, offset, buffer.length - offset);
          if (count <= 0) throw Error('CONTENT_CAPTURE_WRITE_FAILED');
          offset += count;
        }
      } catch { state.stopped = true; }
    } }) };
    capture = state;
    process.once('exit', closeContentCapture);
    return path;
  } catch { return undefined; }
}
export function closeContentCapture(): void {
  const state = capture;
  capture = undefined;
  process.removeListener('exit', closeContentCapture);
  if (state) {
    try { state.writer.dispose(); } catch { /* optional diagnostics */ }
    try { closeSync(state.fd); } catch { /* optional diagnostics */ }
  }
}
export function isContentCaptureEnabled(): boolean { return capture !== undefined && !capture.stopped; }

export function captureProviderContent(kind: 'request.body' | 'response.text' | 'response.tool_input' | 'response.tool_calls', data: unknown, blockId?: string): void {
  const state = capture;
  if (!state || state.stopped) return;
  try {
    const text = typeof data === 'string' ? data : JSON.stringify(data);
    if (typeof text !== 'string') return;
    const attempt = currentApiAttempt();
    const entry = JSON.stringify({ version: 1, timestamp: new Date().toISOString(), kind, diagnosticScope: currentDiagnosticScope(), apiRequestId: attempt?.requestId, attempt: attempt?.attempt, blockId, ...truncateContent(text) }) + '\n';
    const length = Buffer.byteLength(entry);
    // Reserve a terminal marker before reaching the hard cap.
    if (state.bytes + length > MAX_CAPTURE_BYTES - 128) {
      state.writer.write(JSON.stringify({ version: 1, kind: 'capture.truncated', reason: 'byte_limit' }) + '\n');
      state.stopped = true;
      return;
    }
    state.bytes += length;
    state.writer.write(entry);
  } catch { /* observation must never change the provider response */ }
}
