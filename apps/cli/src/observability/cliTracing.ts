// CLI exporter is launcher-opt-in. Never use a project's dotenv/settings as
// authority for an outbound telemetry destination. SDK consumers may install
// their own tracer; this process bootstrap is only called by the executable.
import type { ReadableSpan, SpanProcessor, Span as SdkSpan } from '@opentelemetry/sdk-trace-base';
import { debugCaptureToken, recordLocalSpan } from './debugLog.js';
import type { NodeTracerProvider } from '@opentelemetry/sdk-trace-node';

let provider: NodeTracerProvider | undefined;
let initialized = false;

export function cliTraceEndpoint(env: NodeJS.ProcessEnv): string | undefined {
  if (env.OCEAN_ENABLE_TELEMETRY !== 'true' || env.OTEL_SDK_DISABLED === 'true' || env.OTEL_TRACES_EXPORTER === 'none') return undefined;
  try {
    const configured = env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT?.trim();
    const base = env.OTEL_EXPORTER_OTLP_ENDPOINT?.trim();
    if (!configured && !base) return undefined;
    const endpoint = new URL(configured || base!);
    if (!['http:', 'https:'].includes(endpoint.protocol) || endpoint.username || endpoint.password || endpoint.search || endpoint.hash) return undefined;
    if (!configured) endpoint.pathname = endpoint.pathname.replace(/\/$/, '') + '/v1/traces';
    return endpoint.href;
  } catch { return undefined; }
}

export async function startCliTracing(launcher: NodeJS.ProcessEnv): Promise<void> {
  if (initialized) return;
  initialized = true;
  const url = cliTraceEndpoint(launcher);
  if (launcher.OTEL_SDK_DISABLED === 'true') return;
  try {
    const [{ NodeTracerProvider }, { BatchSpanProcessor }, { OTLPTraceExporter }, { resourceFromAttributes }] = await Promise.all([
      import('@opentelemetry/sdk-trace-node'),
      import('@opentelemetry/sdk-trace-base'),
      import('@opentelemetry/exporter-trace-otlp-http'),
      import('@opentelemetry/resources'),
    ]);
    const processors: SpanProcessor[] = [createLocalSpanProcessor()];
    if (url) {
      const exporter = new OTLPTraceExporter({ url, timeoutMillis: 1500 });
      processors.push(new BatchSpanProcessor(exporter, { exportTimeoutMillis: 1700, maxQueueSize: 512, maxExportBatchSize: 128 }));
    }
    const sdk = new NodeTracerProvider({
      resource: resourceFromAttributes({ 'service.name': 'ocean-cli' }),
      spanProcessors: processors,
    });
    sdk.register();
    provider = sdk;
  } catch {
    // Never print exporter configuration or raw errors into CLI output.
    console.error('[Tracing] CLI_TRACE_START_FAILED');
  }
}

async function bounded(work: () => Promise<void>): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([work(), new Promise<void>(resolve => { timer = setTimeout(resolve, 2000); })]);
  } catch { /* optional tracing must not affect the product result */ }
  finally { if (timer) clearTimeout(timer); }
}

export async function flushCliTracing(): Promise<void> {
  const sdk = provider;
  if (sdk) await bounded(() => sdk.forceFlush());
}

export async function stopCliTracing(): Promise<void> {
  const sdk = provider;
  provider = undefined;
  if (sdk) await bounded(() => sdk.shutdown());
}

// Reuse the Core span hierarchy. No second tracing lifecycle or network sink.
export function createLocalSpanProcessor(): SpanProcessor {
  const captures = new WeakMap<object, object>();
  return {
    onStart(span: SdkSpan) {
      const token = debugCaptureToken();
      if (token) captures.set(span, token);
    },
    onEnd(span: ReadableSpan) {
      const token = captures.get(span);
      if (!token || span.instrumentationScope.name !== 'ocean.agent') return;
      try {
        const attrs: Record<string, string | number | boolean> = {};
        const safeEnums = /^(?:cli|worker|gateway|core|succeeded|failed|cancelled|operation_failed|chat|execute_tool|inline|current_tool_history|session_history|none|microcompact|summary|fallback|cached|local_estimate|provider_prefix_plus_estimate|allow|deny|ask|not_granted|executable|rejected|not_executable|policy|approval|command|session|hook|restored|invoked|selected|preloaded|queued|requested|approved|expired|superseded|context_compaction)$/;
        for (const [key, value] of Object.entries(span.attributes)) {
          if (!/^(?:ocean\.|gen_ai\.|error\.type$)/.test(key)) continue;
          if (typeof value === 'number' && Number.isFinite(value) && value >= 0 || typeof value === 'boolean' || typeof value === 'string' && (safeEnums.test(value) || (/\.id$/.test(key) && /^(?:[a-f0-9-]{36}|[a-f0-9]{64})$/i.test(value)))) attrs[key] = value as string | number | boolean;
        }
        if (!/^ocean\.[a-z_.]+$/.test(span.name)) return;
        const context = span.spanContext();
        recordLocalSpan(token, { name: span.name, traceId: context.traceId, spanId: context.spanId, parentSpanId: span.parentSpanContext?.spanId, startedAt: span.startTime[0] * 1000 + span.startTime[1] / 1e6, durationMs: span.duration[0] * 1000 + span.duration[1] / 1e6, status: span.status.code, attributes: attrs });
      } catch { /* instrumentation cannot change execution */ }
    },
    async forceFlush() {},
    async shutdown() {},
  };
}
