import { NodeSDK } from '@opentelemetry/sdk-node';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { defaultResource, resourceFromAttributes } from '@opentelemetry/resources';
import { SEMRESATTRS_SERVICE_NAME } from '@opentelemetry/semantic-conventions';
import { NestInstrumentation } from '@opentelemetry/instrumentation-nestjs-core';
import { HttpInstrumentation } from '@opentelemetry/instrumentation-http';
import { ExpressInstrumentation } from '@opentelemetry/instrumentation-express';
import { resolveTraceEndpoint } from './otel-config';

/** One SDK construction path; Worker opts into manual Agent spans only. */
export function createTraceSdk(serviceName: 'ocean-gateway' | 'ocean-worker', env: NodeJS.ProcessEnv = process.env): NodeSDK | undefined {
  const endpoint = resolveTraceEndpoint(env);
  if (!endpoint) return undefined;
  const worker = serviceName === 'ocean-worker';
  return new NodeSDK({
    resource: defaultResource().merge(resourceFromAttributes({ [SEMRESATTRS_SERVICE_NAME]: serviceName })),
    traceExporter: new OTLPTraceExporter({ url: endpoint }),
    // Do not expand HTTP instrumentation or implicit metric/log export to Worker.
    ...(worker ? { autoDetectResources: false, metricReaders: [], logRecordProcessors: [] } : {}),
    instrumentations: worker ? [] : [new HttpInstrumentation(), new ExpressInstrumentation(), new NestInstrumentation()],
  });
}

/** Optional diagnostics must never prevent a Worker from starting or closing. */
export function startWorkerTracing(): NodeSDK | undefined {
  try {
    const sdk = createTraceSdk('ocean-worker');
    sdk?.start();
    return sdk;
  } catch {
    console.warn('[Tracing] WORKER_TRACE_START_FAILED');
    return undefined;
  }
}

export async function stopWorkerTracing(sdk?: NodeSDK): Promise<void> {
  if (!sdk) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      sdk.shutdown(),
      new Promise<void>(resolve => { timer = setTimeout(resolve, 2000); }),
    ]);
  } catch {
    console.warn('[Tracing] WORKER_TRACE_SHUTDOWN_FAILED');
  } finally {
    if (timer) clearTimeout(timer);
  }
}
