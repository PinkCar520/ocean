// CLI exporter is launcher-opt-in. Never use a project's dotenv/settings as
// authority for an outbound telemetry destination. SDK consumers may install
// their own tracer; this process bootstrap is only called by the executable.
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
  if (!url) return;
  try {
    const [{ NodeTracerProvider }, { BatchSpanProcessor }, { OTLPTraceExporter }, { resourceFromAttributes }] = await Promise.all([
      import('@opentelemetry/sdk-trace-node'),
      import('@opentelemetry/sdk-trace-base'),
      import('@opentelemetry/exporter-trace-otlp-http'),
      import('@opentelemetry/resources'),
    ]);
    const exporter = new OTLPTraceExporter({ url, timeoutMillis: 1500 });
    const processor = new BatchSpanProcessor(exporter, { exportTimeoutMillis: 1700, maxQueueSize: 512, maxExportBatchSize: 128 });
    const sdk = new NodeTracerProvider({
      resource: resourceFromAttributes({ 'service.name': 'ocean-cli' }),
      spanProcessors: [processor],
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
