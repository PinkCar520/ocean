import { createTraceSdk } from './otel-runtime';

// Existing HTTP Gateway initialization; Worker uses the same SDK factory
// without installing this process-exiting signal handler.
export const otelSDK = createTraceSdk('ocean-gateway');
if (otelSDK) {
  console.log('[Tracing] Initializing OpenTelemetry SDK...');
  otelSDK.start();
  const started = otelSDK;
  process.on('SIGTERM', () => {
    started.shutdown()
      .then(() => console.log('[Tracing] SDK shut down successfully'))
      .catch(() => console.log('[Tracing] SDK shutdown failed'))
      .finally(() => process.exit(0));
  });
}
