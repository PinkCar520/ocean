import { closeSync, mkdtempSync, openSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { trace, isSpanContextValid } from '@opentelemetry/api';

const MAX_BYTES = 1024 * 1024;
type Provider = 'anthropic' | 'gemini' | 'deepseek' | 'dashscope' | 'openai' | 'local';
type Purpose = 'agent' | 'summary';
type Correlation = { traceId?: string; spanId?: string };
type Evidence = Correlation & { requestId: string; provider: Provider; purpose: Purpose } & (
  { event: 'provider.request'; bodyBytes?: number } |
  { event: 'provider.headers'; status: number; elapsedMs: number } |
  { event: 'provider.fetch_failed'; elapsedMs: number; cancelled: boolean }
);
let sink: { fd: number; path: string; bytes: number; full: boolean } | undefined;

/** Launcher opt-in only. Never append to an existing file or follow a final symlink. */
export function enableDebugLogging(file?: string): string | undefined {
  if (sink) return sink.path;
  try {
    const path = file === undefined ? join(mkdtempSync(join(tmpdir(), 'ocean-debug-')), 'debug.jsonl') : resolve(file);
    const fd = openSync(path, 'wx', 0o600);
    sink = { fd, path, bytes: 0, full: false };
    return path;
  } catch { return undefined; }
}

export function closeDebugLogging(): void {
  const current = sink;
  sink = undefined;
  if (current) try { closeSync(current.fd); } catch { /* optional evidence */ }
}

function writeEvidence(evidence: Evidence): void {
  const current = sink;
  if (!current || current.full) return;
  try {
    const line = Buffer.from(JSON.stringify({ version: 1, timestamp: new Date().toISOString(), ...evidence }) + '\n');
    if (current.bytes + line.length > MAX_BYTES) {
      current.full = true;
      return;
    }
    const written = writeSync(current.fd, line);
    current.bytes += written;
    if (written !== line.length) current.full = true;
  } catch { current.full = true; }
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
  if (!sink || sink.full) return globalThis.fetch(input, init);
  const base = { requestId: randomUUID(), provider, purpose, ...correlation() };
  const started = performance.now();
  writeEvidence({ ...base, event: 'provider.request', ...(typeof init?.body === 'string' ? { bodyBytes: Buffer.byteLength(init.body) } : {}) });
  try {
    const response = await globalThis.fetch(input, init);
    writeEvidence({ ...base, event: 'provider.headers', status: response.status, elapsedMs: Math.round(performance.now() - started) });
    return response;
  } catch (error) {
    writeEvidence({ ...base, event: 'provider.fetch_failed', elapsedMs: Math.round(performance.now() - started), cancelled: init?.signal?.aborted === true });
    throw error;
  }
}
