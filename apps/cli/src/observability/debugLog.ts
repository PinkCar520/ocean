import { closeSync, mkdtempSync, openSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { trace, isSpanContextValid } from '@opentelemetry/api';
import { createBufferedWriter, type BufferedWriter } from './bufferedWriter.js';
import { parseDebugFilter, shouldShowDebugCategories, type DebugFilter } from './debugFilter.js';

const MAX_BYTES = 1024 * 1024;
type Provider = 'anthropic' | 'gemini' | 'deepseek' | 'dashscope' | 'openai' | 'local';
type Purpose = 'agent' | 'summary';
type Correlation = { traceId?: string; spanId?: string };
type Evidence = Correlation & { requestId: string; provider: Provider; purpose: Purpose } & (
  { event: 'provider.request'; bodyBytes?: number } |
  { event: 'provider.headers'; status: number; elapsedMs: number } |
  { event: 'provider.fetch_failed'; elapsedMs: number; cancelled: boolean }
);
type Sink = { fd: number; path: string; bytes: number; full: boolean; failed: boolean; writer: BufferedWriter; filter: DebugFilter | null };
let sink: Sink | undefined;

/** Launcher opt-in only. Never append to an existing file or follow a final symlink. */
export function enableDebugLogging(file?: string, filter?: string): string | undefined {
  if (sink) return sink.path;
  try {
    const path = file === undefined ? join(mkdtempSync(join(tmpdir(), 'ocean-debug-')), 'debug.jsonl') : resolve(file);
    const fd = openSync(path, 'wx', 0o600);
    const current: Sink = { fd, path, bytes: 0, full: false, failed: false, filter: parseDebugFilter(filter),
      writer: createBufferedWriter({ maxBufferSize: 100, maxBufferBytes: 64 * 1024, flushIntervalMs: 1000,
        writeFn(content) {
          if (current.failed) return;
          try {
            const buffer = Buffer.from(content);
            let offset = 0;
            while (offset < buffer.length) {
              const count = writeSync(fd, buffer, offset, buffer.length - offset);
              if (count <= 0) throw new Error('DEBUG_WRITE_FAILED');
              offset += count;
            }
          } catch { current.failed = true; }
        },
      }),
    };
    sink = current;
    return path;
  } catch { return undefined; }
}

export function closeDebugLogging(): void {
  const current = sink;
  sink = undefined;
  if (current) {
    try { current.writer.dispose(); } catch { /* optional evidence */ }
    try { closeSync(current.fd); } catch { /* optional evidence */ }
  }
}

export function flushDebugLogs(): void {
  try { sink?.writer.flush(); } catch { /* optional evidence */ }
}

function writeEvidence(current: Sink, evidence: Evidence): void {
  // Do not write an in-flight response into a different diagnostic sink.
  if (sink !== current || current.full || current.failed) return;
  if (!shouldShowDebugCategories(['api', 'provider', evidence.provider], current.filter)) return;
  try {
    const line = Buffer.from(JSON.stringify({ version: 1, timestamp: new Date().toISOString(), ...evidence }) + '\n');
    if (current.bytes + line.length > MAX_BYTES) {
      current.full = true;
      return;
    }
    // Reserve bytes before queuing: bound both on-disk data and pending writes.
    current.bytes += line.length;
    current.writer.write(line.toString('utf8'));
  } catch { current.failed = true; }
}

function correlation(): Correlation {
  try {
    const context = trace.getActiveSpan()?.spanContext();
    if (context && isSpanContextValid(context)) return { traceId: context.traceId, spanId: context.spanId };
  } catch { /* optional telemetry */ }
  return {};
}

/** Actual provider fetch boundary. Return the original response without cloning,
 * consuming, buffering or changing the body, signal, URL or retry decision. */
export async function diagnosticProviderFetch(provider: Provider, purpose: Purpose, input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const current = sink;
  if (!current || current.full || current.failed) return globalThis.fetch(input, init);
  const base = { requestId: randomUUID(), provider, purpose, ...correlation() };
  const started = performance.now();
  writeEvidence(current, { ...base, event: 'provider.request', ...(typeof init?.body === 'string' ? { bodyBytes: Buffer.byteLength(init.body) } : {}) });
  try {
    const response = await globalThis.fetch(input, init);
    writeEvidence(current, { ...base, event: 'provider.headers', status: response.status, elapsedMs: Math.round(performance.now() - started) });
    return response;
  } catch (error) {
    writeEvidence(current, { ...base, event: 'provider.fetch_failed', elapsedMs: Math.round(performance.now() - started), cancelled: init?.signal?.aborted === true });
    throw error;
  }
}
