import { createHash, randomUUID } from 'node:crypto';
import { closeSync, mkdtempSync, openSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createBufferedWriter, type BufferedWriter } from './bufferedWriter.js';
import { currentDiagnosticScope } from './sessionScope.js';
import { currentApiAttempt } from './logging.js';

// Explicit launcher opt-in only. Separate local artifact: never send content
// to the OTLP exporter, metadata debug tail, bundle or diagnostic model prompt.
// No URL, HTTP headers or provider error objects are accepted.
// Keep each encoded JSONL record bounded even for JSON-escaped control characters.
// The old 60 KiB per-value truncation was a remote telemetry field limit,
// not a requirement of this private local file.
const CHUNK_CODE_UNITS = 8 * 1024;
const MAX_CAPTURE_BYTES = 8 * 1024 * 1024;
const TERMINAL_RESERVE = 512;

function splitContent(text: string): string[] {
  const chunks: string[] = [];
  for (let offset = 0; offset < text.length;) {
    let end = Math.min(offset + CHUNK_CODE_UNITS, text.length);
    // Do not separate the two UTF-16 code units of a supplementary character.
    if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1]) &&
      /[\uDC00-\uDFFF]/.test(text[end])) end--;
    chunks.push(text.slice(offset, end));
    offset = end;
  }
  return chunks.length ? chunks : [''];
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

export function captureProviderContent(kind: 'request.body' | 'response.text' | 'response.tool_input' | 'response.tool_calls' | 'response.incomplete' | 'tool.result' | 'shell.result', data: unknown, blockId?: string): void {
  const state = capture;
  if (!state || state.stopped) return;
  try {
    const text = typeof data === 'string' ? data : JSON.stringify(data);
    if (typeof text !== 'string') return;
    const attempt = currentApiAttempt();
    const captureId = randomUUID();
    const contentBytes = Buffer.byteLength(text);
    const stop = () => {
      const marker = JSON.stringify({ version: 2, kind: 'capture.truncated', reason: 'byte_limit', captureId, contentBytes }) + '\n';
      state.bytes += Buffer.byteLength(marker);
      state.writer.write(marker);
      state.stopped = true;
    };
    // Reject an over-budget value before allocating its chunks. Never persist
    // only the prefix of a logical capture due to the total file budget.
    const remaining = MAX_CAPTURE_BYTES - TERMINAL_RESERVE - state.bytes;
    if (contentBytes > remaining) { stop(); return; }
    const chunks = splitContent(text);
    const contentSha256 = createHash('sha256').update(text).digest('hex');
    const base = { version: 2, timestamp: new Date().toISOString(), kind, diagnosticScope: currentDiagnosticScope(), apiRequestId: attempt?.requestId, attempt: attempt?.attempt, blockId, captureId, contentBytes, contentSha256, chunkCount: chunks.length };
    const entries: string[] = [];
    let length = 0;
    for (const [chunkIndex, content] of chunks.entries()) {
      const entry = JSON.stringify({ ...base, chunkIndex, content, truncated: false }) + '\n';
      length += Buffer.byteLength(entry);
      if (length > remaining) { stop(); return; }
      entries.push(entry);
    }
    state.bytes += length;
    for (const entry of entries) state.writer.write(entry);
  } catch { /* observation must never change the provider response */ }
}

/** The same decoded, final provider response shape for both model adapters.
 * Never include reasoning, provider metadata, headers, or raw errors.
 */
export function captureModelResponse(text: string, calls: readonly { toolCallId: string; toolName: string; input: unknown }[]): void {
  if (!isContentCaptureEnabled()) return;
  try {
    captureProviderContent('response.text', text);
    captureProviderContent('response.tool_calls', calls.map(call => ({ id: call.toolCallId, name: call.toolName, input: call.input })));
  } catch { /* optional observation */ }
}
