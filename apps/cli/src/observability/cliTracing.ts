import { currentDiagnosticScope } from './sessionScope.js';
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
  const captures = new WeakMap<object, { token: object; scope?: string }>();
  return {
    onStart(span: SdkSpan) {
      const token = debugCaptureToken();
      if (token) captures.set(span, { token, scope: currentDiagnosticScope() });
    },
    onEnd(span: ReadableSpan) {
      const capture = captures.get(span);
      if (!capture || span.instrumentationScope.name !== 'ocean.agent') return;
      try {
        const attrs: Record<string, string | number | boolean> = {};
        const allowedKeys = new Set(["ocean.run.id","ocean.step.id","ocean.job.id","ocean.session.id","ocean.tool.invocation.id","ocean.operation.outcome","error.type","ocean.worker.","ocean.host","ocean.model.call","gen_ai.operation.name","gen_ai.usage.input_tokens","gen_ai.usage.output_tokens","ocean.tool.execute","ocean.context.compact","ocean.context.kind","ocean.context.strategy","ocean.context.accounting","ocean.context.cached","ocean.context.before_tokens_estimate","ocean.context.after_tokens_estimate","ocean.context.budget_tokens","ocean.context.summarize","ocean.model.purpose","ocean.permission.decision","ocean.permission.host","ocean.permission.action","ocean.approval.wait","ocean.approval.host","ocean.approval.verdict","ocean.approval.gate","ocean.approval.gate_state","ocean.approval.state","ocean.approval.id","ocean.approval.wait_ms","ocean.approval.lifecycle","ocean.tool.authorization","ocean.authorization.host","ocean.authorization.source","ocean.approval.cancel_batch","ocean.approval.cancelled_count","ocean.skill.activated","ocean.skill.mode","ocean.mcp.","ocean.subagent.execute","ocean.child.session.id","ocean.subagent.lifecycle","ocean.child.run.id","ocean.subagent.state","ocean.skill.bindings_verified","ocean.skill.count","ocean.provider.attempt","ocean.provider.retry_scheduled","ocean.provider.retry_delay_ms"]);
        const safeEnums = /^(?:cli|worker|gateway|core|succeeded|failed|cancelled|operation_failed|chat|execute_tool|inline|current_tool_history|session_history|none|microcompact|summary|fallback|cached|local_estimate|provider_prefix_plus_estimate|allow|deny|ask|not_granted|executable|rejected|not_executable|policy|approval|command|session|hook|restored|invoked|selected|preloaded|queued|requested|approved|expired|superseded|context_compaction)$/;
        for (const [key, value] of Object.entries(span.attributes)) {
          if (!allowedKeys.has(key)) continue;
          if (typeof value === 'number' && Number.isFinite(value) && value >= 0 || typeof value === 'boolean' || typeof value === 'string' && (safeEnums.test(value) || (/\.id$/.test(key) && /^(?:[a-f0-9-]{36}|[a-f0-9]{64})$/i.test(value)))) attrs[key] = value as string | number | boolean;
        }
        if (!/^ocean\.[a-z_.]+$/.test(span.name)) return;
        const events = span.events.filter(event => ['ocean.permission.decision', 'ocean.approval.gate', 'ocean.tool.authorization', 'ocean.skill.activated', 'ocean.skill.bindings_verified', 'ocean.provider.retry_scheduled'].includes(event.name)).map(event => {
          const attributes: Record<string, string | number | boolean> = {};
          for (const [key, value] of Object.entries(event.attributes ?? {})) {
            if (!allowedKeys.has(key)) continue;
            if (typeof value === 'number' && Number.isFinite(value) && value >= 0 || typeof value === 'boolean' || typeof value === 'string' && (safeEnums.test(value) || (/\.id$/.test(key) && /^(?:[a-f0-9-]{36}|[a-f0-9]{64})$/i.test(value)))) attributes[key] = value as string | number | boolean;
          }
          return { name: event.name, timestampMs: event.time[0] * 1000 + event.time[1] / 1e6, attributes };
        });
        const context = span.spanContext();
        recordLocalSpan(capture.token, { name: span.name, traceId: context.traceId, spanId: context.spanId, parentSpanId: span.parentSpanContext?.spanId, startedAt: span.startTime[0] * 1000 + span.startTime[1] / 1e6, durationMs: span.duration[0] * 1000 + span.duration[1] / 1e6, status: span.status.code, attributes: attrs, events }, capture.scope);
      } catch { /* instrumentation cannot change execution */ }
    },
    async forceFlush() {},
    async shutdown() {},
  };
}
