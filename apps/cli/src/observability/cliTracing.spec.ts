import { describe, expect, it } from 'vitest';
import { cliTraceEndpoint } from './cliTracing.js';

describe('CLI telemetry launcher authority', () => {
  const enabled = { OCEAN_ENABLE_TELEMETRY: 'true' };
  it('requires both opt-in and an explicit endpoint', () => {
    expect(cliTraceEndpoint({ OTEL_EXPORTER_OTLP_ENDPOINT: 'http://127.0.0.1:4318' })).toBeUndefined();
    expect(cliTraceEndpoint(enabled)).toBeUndefined();
    expect(cliTraceEndpoint({ ...enabled, OTEL_EXPORTER_OTLP_ENDPOINT: 'http://127.0.0.1:4318' })).toBe('http://127.0.0.1:4318/v1/traces');
    expect(cliTraceEndpoint({ ...enabled, OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: 'https://collector.example/custom' })).toBe('https://collector.example/custom');
  });
  it('rejects disable switches and ambiguous/credential-bearing endpoints', () => {
    for (const endpoint of ['file:///tmp/secret', 'https://a:b@collector.example', 'https://collector.example?private=1', 'invalid']) {
      expect(cliTraceEndpoint({ ...enabled, OTEL_EXPORTER_OTLP_ENDPOINT: endpoint })).toBeUndefined();
    }
    expect(cliTraceEndpoint({ ...enabled, OTEL_SDK_DISABLED: 'true', OTEL_EXPORTER_OTLP_ENDPOINT: 'http://collector:4318' })).toBeUndefined();
    expect(cliTraceEndpoint({ ...enabled, OTEL_TRACES_EXPORTER: 'none', OTEL_EXPORTER_OTLP_ENDPOINT: 'http://collector:4318' })).toBeUndefined();
  });
});
