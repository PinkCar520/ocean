import { diagnosticPaths } from './diagnosticPaths.js';
import { captureProviderContent, isContentCaptureEnabled } from './contentCapture.js';
import { currentDiagnosticScope } from './sessionScope.js';
import { currentApiAttempt, observeApiGateway } from './logging.js';
import { extractConnectionErrorDetails } from './errorUtils.js';
import { closeSync, mkdtempSync, openSync, writeSync, readSync, fstatSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { trace, isSpanContextValid, type Attributes } from '@opentelemetry/api';
import { createBufferedWriter, type BufferedWriter } from './bufferedWriter.js';
import { parseDebugFilter, shouldShowDebugCategories, type DebugFilter } from './debugFilter.js';

const MAX_BYTES = 1024 * 1024;

// Reference utils/debug.ts: ordered debug levels and runtime enablement.
// Keep the Ocean evidence schema allowlisted rather than accepting arbitrary
// debug strings that may contain credentials or user content.
export type DebugLogLevel = 'verbose' | 'debug' | 'info' | 'warn' | 'error';
const LEVEL_ORDER: Record<DebugLogLevel, number> = {
  verbose: 0, debug: 1, info: 2, warn: 3, error: 4,
};
export function getMinDebugLogLevel(): DebugLogLevel {
  const raw = process.env.OCEAN_DEBUG_LOG_LEVEL?.toLowerCase().trim();
  return raw && Object.hasOwn(LEVEL_ORDER, raw) ? raw as DebugLogLevel : 'debug';
}
export function isDebugMode(): boolean { return sink !== undefined; }
export function getDebugLogPath(): string | undefined { return sink?.path; }

type Provider = 'anthropic' | 'gemini' | 'deepseek' | 'dashscope' | 'openai' | 'local';
type Purpose = 'agent' | 'summary';
type Correlation = { traceId?: string; spanId?: string; apiRequestId?: string; apiAttempt?: number };
type Evidence = Correlation & { requestId: string; provider: Provider; purpose: Purpose } & (
  { event: 'provider.request'; bodyBytes?: number } |
  { event: 'provider.headers'; status: number; elapsedMs: number } |
  { event: 'provider.fetch_failed'; elapsedMs: number; cancelled: boolean; connectionCode?: string; sslError?: boolean }
);
type Sink = { fd: number; path: string; bytes: number; full: boolean; failed: boolean; writer: BufferedWriter; filter: DebugFilter | null; stderr: boolean };
let sink: Sink | undefined;
// A direct process.exit() skips async finalizers. Drain the bounded synchronous
// writer on exit as in the reference explicit-debug lifecycle.
function onProcessExit(): void { closeDebugLogging(); }

/** Explicit launcher or user-command opt-in only. Never append to an existing file or follow a final symlink. */
export function enableDebugLogging(file?: string, filter?: string, stderr = false): string | undefined {
  if (sink) return sink.path;
  try {
    const path = file === undefined ? join(mkdtempSync(join(tmpdir(), 'ocean-debug-')), 'debug.jsonl') : resolve(file);
    const fd = openSync(path, 'wx+', 0o600);
    const current: Sink = { fd, path, bytes: 0, full: false, failed: false, filter: parseDebugFilter(filter), stderr,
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
    process.once('exit', onProcessExit);
    return path;
  } catch { return undefined; }
}

/** Runtime activation reports the capture boundary; it never implies history
 * was recorded before the user enabled diagnostics. */
export function enableSessionDebugLogging(): { path: string; alreadyActive: boolean } | undefined {
  const alreadyActive = isDebugMode();
  const path = enableDebugLogging();
  return path === undefined ? undefined : { path, alreadyActive };
}

export function sessionDebugStatus(): string {
  const result = enableSessionDebugLogging();
  if (!result) return 'Debug logging unavailable.';
  return result.alreadyActive ? 'Debug logging is active: ' + result.path
    : 'Debug logging enabled: ' + result.path + '\nEarlier activity was not captured. Reproduce the issue to collect evidence.';
}

export function closeDebugLogging(): void {
  const current = sink;
  sink = undefined;
  process.removeListener('exit', onProcessExit);
  if (current) {
    try { current.writer.dispose(); } catch { /* optional evidence */ }
    try { closeSync(current.fd); } catch { /* optional evidence */ }
  }
}

export function flushDebugLogs(): void {
  try { sink?.writer.flush(); } catch { /* optional evidence */ }
}

function writeEvidence(current: Sink, evidence: Evidence): void {
  const level: DebugLogLevel = evidence.event === 'provider.fetch_failed' ? 'error'
    : evidence.event === 'provider.headers' ? (evidence.status >= 500 ? 'error' : evidence.status >= 400 ? 'warn' : 'info') : 'debug';
  if (LEVEL_ORDER[level] < LEVEL_ORDER[getMinDebugLogLevel()]) return;
  // Do not write an in-flight response into a different diagnostic sink.
  if (sink !== current || current.full || current.failed) return;
  if (!shouldShowDebugCategories(['api', 'provider', evidence.provider], current.filter)) return;
  appendEvidence(current, level, evidence);
}

function appendEvidence(current: Sink, level: DebugLogLevel, evidence: object, scope: string | null | undefined = currentDiagnosticScope()): void {
  if (sink !== current || current.full || current.failed) return;
  try {
    const line = Buffer.from(JSON.stringify({ version: 1, timestamp: new Date().toISOString(), level, ...evidence, diagnosticScope: scope ?? undefined }) + '\n');
    if (current.bytes + line.length > MAX_BYTES) {
      current.full = true;
      return;
    }
    // Reserve bytes before queuing: bound both on-disk data and pending writes.
    current.bytes += line.length;
    current.writer.write(line.toString('utf8'));
    if (current.stderr) { try { process.stderr.write(line); } catch { /* observer only */ } }
  } catch { current.failed = true; }
}

/** Only called by the allowlisted API lifecycle event module. */
export function recordDiagnosticEvent(event: string, attributes: Attributes): void {
  const current = sink;
  if (!current || !shouldShowDebugCategories(['api', 'provider', 'lifecycle'], current.filter)) return;
  const level: DebugLogLevel = event === 'api_error' ? 'error' : event === 'api_retry' ? 'warn' : event === 'api_query' ? 'debug' : 'info';
  if (LEVEL_ORDER[level] < LEVEL_ORDER[getMinDebugLogLevel()]) return;
  appendEvidence(current, level, { event, ...correlation(), attributes });
}

/** Metadata only; no command, output, branch, SHA, PR number or URL. */
export function recordGitOperation(token: object | undefined, operation: string, shell: string): void {
  const current = sink;
  if (!current || token !== current || !shouldShowDebugCategories(['git', 'tool'], current.filter)) return;
  if (LEVEL_ORDER.info < LEVEL_ORDER[getMinDebugLogLevel()]) return;
  if (!['commit', 'amend', 'cherry_pick', 'push', 'pull', 'merge', 'rebase', 'pr_create', 'pr_edit', 'pr_merge', 'pr_comment', 'pr_close', 'pr_ready'].includes(operation) ||
      !['bash', 'powershell'].includes(shell)) return;
  appendEvidence(current, 'info', { event: 'git.operation', operation, shell, evidence: 'command_output', ...correlation() });
}

/** Local opt-in permission evidence: bounded reason codes and opaque correlation.
 * Never emit model arguments, rule text, paths, or custom MCP names. */
export type PermissionDenialStage = 'policy' | 'plan_guard' | 'tool_guard' | 'additional_permission' | 'internal_resource';
export function recordPermissionDenial(token: object | undefined, invocationId: string, toolName: string, stage: PermissionDenialStage): void {
  const current=sink;
  if (!current || token!==current || !shouldShowDebugCategories(['permission','tool','lifecycle'],current.filter)) return;
  if (LEVEL_ORDER.warn < LEVEL_ORDER[getMinDebugLogLevel()]) return;
  if (!['policy','plan_guard','tool_guard','additional_permission','internal_resource'].includes(stage)) return;
  const tool=['bash','powershell','file_read','file_write','file_edit','file_patch','grep','glob','task_plan','local_git','notebook_edit','activate_skill','delegate_task','checkpoint','lsp','project_memory'].includes(toolName)
    ? toolName : toolName.startsWith('mcp__') ? 'mcp' : 'other';
  const invocationDigest=typeof invocationId==='string' && invocationId.length>0 && invocationId.length<=1024
    ? createHash('sha256').update(invocationId).digest('hex') : undefined;
  appendEvidence(current,'warn',{event:'permission.denied',tool,stage,invocationDigest,...correlation()});
}

/** Local tool evidence shares the existing invocation digest and diagnostic sink.
 * Exact identifiers and tool payloads are confined to explicit content capture.
 */
function invocationDigest(id: string): string | undefined {
  return typeof id === 'string' && id.length > 0 && id.length <= 1024
    ? createHash('sha256').update(id).digest('hex') : undefined;
}

function diagnosticToolName(name: string): string {
  return ['bash','powershell','file_read','file_write','file_edit','file_patch','grep','glob','task_plan','local_git','notebook_edit','activate_skill','delegate_task','checkpoint','lsp','project_memory'].includes(name)
    ? name : name.startsWith('mcp__') ? 'mcp' : 'other';
}

export async function observeCliToolExecution<T>(toolName: string, id: string, work: () => Promise<T>): Promise<T> {
  const token = debugCaptureToken();
  const captureEnabled = isContentCaptureEnabled();
  if (!token && !captureEnabled) return work();
  const started = performance.now();
  const settle = (output: unknown, thrown: boolean) => {
    try {
      const value = output && typeof output === 'object' ? output as Record<string, unknown> : undefined;
      const failed = thrown || !!value && 'error' in value;
      const reason = thrown ? 'exception' : failed
        ? ['validation', 'execution', 'cancelled'].includes(String(value?.errorCode)) ? value?.errorCode : 'tool_error'
        : undefined;
      const durationMs = Math.max(0, performance.now() - started);
      const current = sink;
      const level = failed ? 'warn' : 'info';
      if (current && token === current && shouldShowDebugCategories(['tool', 'lifecycle'], current.filter) &&
        LEVEL_ORDER[level] >= LEVEL_ORDER[getMinDebugLogLevel()]) {
        appendEvidence(current, level, { event: 'tool.execution', tool: diagnosticToolName(toolName),
          invocationDigest: invocationDigest(id), durationMs, outcome: failed ? 'failed' : 'succeeded', reason, ...correlation() });
      }
      if (captureEnabled) {
        // Do not duplicate UI rendering or security audit payloads into content evidence.
        const result = thrown ? { error: output instanceof Error ? output.message : String(output) }
          : value && 'data' in value ? { data: value.data, error: value.error, errorCode: value.errorCode } : output;
        captureProviderContent('tool.result', { invocationId: id, toolName, durationMs, outcome: failed ? 'failed' : 'succeeded', result }, id);
      }
    } catch { /* instrumentation never changes settlement */ }
  };
  try {
    const result = await work();
    settle(result, false);
    return result;
  } catch (error) {
    settle(error, true);
    throw error;
  }
}

/** Observe only the actual shell boundary, never infer a zero exit from a tool result.
 * Missing numeric process status is explicitly unknown.
 */
export function recordShellSettlement(token: object | undefined, shell: 'bash' | 'powershell', id: string | undefined,
  exitCode: unknown, output?: { stdout?: unknown; stderr?: unknown }): void {
  if (!id) return;
  try {
    const code = typeof exitCode === 'number' && Number.isSafeInteger(exitCode) ? exitCode : null;
    const current = sink;
    const level = code === 0 ? 'info' : 'warn';
    if (current && token === current && shouldShowDebugCategories(['tool', 'lifecycle'], current.filter) &&
      LEVEL_ORDER[level] >= LEVEL_ORDER[getMinDebugLogLevel()]) {
      appendEvidence(current, level, { event: 'shell.settlement', tool: shell, invocationDigest: invocationDigest(id), exitCode: code, ...correlation() });
    }
    if (isContentCaptureEnabled()) captureProviderContent('shell.result', { invocationId: id, toolName: shell, exitCode: code,
      stdout: typeof output?.stdout === 'string' ? output.stdout : undefined,
      stderr: typeof output?.stderr === 'string' ? output.stderr : undefined }, id);
  } catch { /* optional observation */ }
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
  if (typeof init?.body === 'string') captureProviderContent('request.body', init.body);
  const current = sink;
  if (!current || current.full || current.failed) return globalThis.fetch(input, init);
  const attempt = currentApiAttempt();
  const base = { requestId: randomUUID(), provider, purpose: attempt?.purpose ?? purpose, ...correlation(), ...(attempt && { apiRequestId: attempt.requestId, apiAttempt: attempt.attempt }) };
  const started = performance.now();
  writeEvidence(current, { ...base, event: 'provider.request', ...(typeof init?.body === 'string' ? { bodyBytes: Buffer.byteLength(init.body) } : {}) });
  try {
    const response = await globalThis.fetch(input, init);
    try { observeApiGateway(response.headers); } catch { /* observer only */ }
    writeEvidence(current, { ...base, event: 'provider.headers', status: response.status, elapsedMs: Math.round(performance.now() - started) });
    return response;
  } catch (error) {
    const details = extractConnectionErrorDetails(error);
    const code = details?.code;
    const safeCode = code && /^(?:E[A-Z0-9_]{1,63}|CERT_[A-Z_]+|UNABLE_TO_[A-Z_]+|SELF_SIGNED_CERT_IN_CHAIN|DEPTH_ZERO_SELF_SIGNED_CERT|HOSTNAME_MISMATCH|PATH_LENGTH_EXCEEDED)$/.test(code) ? code : undefined;
    writeEvidence(current, { ...base, event: 'provider.fetch_failed', elapsedMs: Math.round(performance.now() - started), cancelled: init?.signal?.aborted === true, ...(safeCode && { connectionCode: safeCode, sslError: details?.isSSLError }) });
    throw error;
  }
}

// Capture only spans that began within the same explicitly enabled sink.
export function debugCaptureToken(): object | undefined { return sink; }
export function recordLocalSpan(token: object | undefined, evidence: object, scope?: string): void {
  const current = sink;
  if (!current || token !== current || !shouldShowDebugCategories(['trace', 'lifecycle'], current.filter)) return;
  if (LEVEL_ORDER.info < LEVEL_ORDER[getMinDebugLogLevel()]) return;
  appendEvidence(current, 'info', { event: 'trace.span', ...evidence }, scope ?? null);
}

/** Read from the already-open private descriptor, never reopen a replaceable path.
 * Adapt reference bundled debug skill's 64 KiB / 20-line tail. */
export function readDebugSnapshot(maxBytes = MAX_BYTES, scope?: string): { content: string; truncated: boolean } | undefined {
  const current = sink;
  if (!current) return;
  try {
    flushDebugLogs();
    const size = fstatSync(current.fd).size;
    const readSize = Math.min(size, Math.max(0, Math.min(MAX_BYTES, scope ? MAX_BYTES : maxBytes)));
    const buffer = Buffer.alloc(readSize);
    let count = 0;
    while (count < readSize) {
      const n = readSync(current.fd, buffer, count, readSize - count, size - readSize + count);
      if (n === 0) break;
      count += n;
    }
    let content = buffer.toString('utf8', 0, count);
    if (size > readSize) { const boundary = content.indexOf('\n'); content = boundary < 0 ? '' : content.slice(boundary + 1); }
    if (content && !content.endsWith('\n')) { const boundary = content.lastIndexOf('\n'); content = boundary < 0 ? '' : content.slice(0, boundary + 1); }
    if (scope) {
      content = content.split('\n').filter(line => { try { return JSON.parse(line).diagnosticScope === scope; } catch { return false; } }).map(line => line + '\n').join('');
      if (Buffer.byteLength(content) > maxBytes) {
        const tail = Buffer.from(content).subarray(-maxBytes).toString('utf8');
        const boundary = tail.indexOf('\n');
        return { content: boundary < 0 ? '' : tail.slice(boundary + 1), truncated: true };
      }
    }
    return { content, truncated: current.full || current.failed || size > readSize };
  } catch { return undefined; }
}

export function diagnosticCommand(args: string, scope?: string): string {
  if (args === 'paths') return diagnosticPaths(getDebugLogPath()) || 'No diagnostic files for this process.';
  if (args === 'export' || args === 'perfetto') {
    const snapshot = readDebugSnapshot(MAX_BYTES, scope);
    if (!snapshot) return 'No diagnostic capture available. Run /debug and reproduce the issue first.';
    try {
      const events = snapshot.content.split('\n').filter(Boolean).map(line => JSON.parse(line));
      const path = join(mkdtempSync(join(tmpdir(), 'ocean-diagnostic-export-')), args === 'perfetto' ? 'trace.json' : 'diagnostics.json');
      const document = args === 'perfetto' ? toPerfettoTrace(events, snapshot.truncated, scope ? 'session' : 'cli-process') : { version: 1, scope: scope ? 'session' : 'cli-process', truncated: snapshot.truncated, events };
      writeFileSync(path, JSON.stringify(document, null, 2), { flag: 'wx', mode: 0o600 });
      return (scope ? 'Session' : 'Process') + ' diagnostic bundle exported: ' + path;
    } catch { return 'Diagnostic export failed.'; }
  }
  if (args && args !== 'tail') return 'Usage: /debug [paths|open debug|open sensitive|tail|export|perfetto|diagnose]';
  const status = scope ? (() => { const result = enableSessionDebugLogging(); return result ? (result.alreadyActive ? 'Session diagnostic capture active.' : 'Diagnostic logging enabled. Earlier activity was not captured. Reproduce the issue to collect evidence.') : 'Debug logging unavailable.'; })() : sessionDebugStatus();
  const snapshot = readDebugSnapshot(64 * 1024, scope);
  const lines = snapshot?.content.trimEnd().split('\n').filter(Boolean).slice(-20) ?? [];
  return lines.length ? status + '\nRecent diagnostic events:\n' + lines.join('\n') : status;
}

// Chrome Trace Event format, as used by reference perfettoTracing.ts. Convert
// captured Core spans rather than introducing a parallel live span registry.
export function toPerfettoTrace(events: readonly { event?: string; name?: string; traceId?: string; spanId?: string; parentSpanId?: string; startedAt?: number; durationMs?: number; attributes?: unknown; status?: number }[], truncated: boolean, scope = 'cli-process') {
  const tracks = new Map<string, number>();
  const spans = events.filter(event => event.event === 'trace.span' && typeof event.name === 'string' && typeof event.startedAt === 'number' && typeof event.durationMs === 'number');
  const origin = spans.reduce((min, span) => Math.min(min, span.startedAt!), Infinity);
  const traceEvents = spans.map(span => {
    const key = span.traceId ?? 'unknown';
    if (!tracks.has(key)) tracks.set(key, tracks.size + 1);
    return { name: span.name, cat: 'ocean.agent', ph: 'X', ts: Math.round((span.startedAt! - origin) * 1000), dur: Math.round(span.durationMs! * 1000), pid: 1, tid: tracks.get(key), args: { traceId: span.traceId, spanId: span.spanId, parentSpanId: span.parentSpanId, status: span.status, attributes: span.attributes } };
  });
  return { traceEvents, metadata: { scope, truncated } };
}
