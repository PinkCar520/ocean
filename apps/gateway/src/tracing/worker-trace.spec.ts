import { NodeSDK } from '@opentelemetry/sdk-node';
import { context, trace, SpanStatusCode } from '@opentelemetry/api';
import { traceWorkerDelivery, traceWorkerModel, traceWorkerTool } from './worker-trace';
import { createTraceSdk } from './otel-runtime';

describe('content-free Worker OpenTelemetry', () => {
  const runId = '11111111-1111-4111-8111-111111111111';
  const stepId = '22222222-2222-4222-8222-222222222222';
  const spans: Array<{ name: string; traceId: string; spanId: string; parentId?: string; attrs: Record<string, unknown>; status: number }> = [];
  let sdk: NodeSDK;

  beforeAll(() => {
    // Use the existing real SDK, in-memory exporter, and real context manager.
    sdk = new NodeSDK({
      autoDetectResources: false, instrumentations: [], metricReaders: [], logRecordProcessors: [],
      traceExporter: {
        export(batch, callback) {
          for (const s of batch) spans.push({
            name: s.name, traceId: s.spanContext().traceId, spanId: s.spanContext().spanId,
            parentId: s.parentSpanContext?.spanId, attrs: { ...s.attributes }, status: s.status.code,
          });
          callback({ code: 0 });
        },
        async shutdown() {},
      },
    });
    sdk.start();
  });

  afterAll(() => { trace.disable(); context.disable(); });

  it('requires configured endpoint before constructing SDK', () => {
    expect(createTraceSdk('ocean-worker', { NODE_ENV: 'production' })).toBeUndefined();
    expect(createTraceSdk('ocean-worker', { ENABLE_TRACING: 'false', OTEL_EXPORTER_OTLP_ENDPOINT: 'http://collector:4318/v1/traces' })).toBeUndefined();
  });

  it('exports parent-child spans, actual usage and bounded outcomes without product content', async () => {
    const cancel = new AbortController();
    const error = new Error('private credential and source');
    const model = { text: 'private answer', usage: { inputTokens: 42, outputTokens: 7 }, toolCalls: [] };
    let executions = 0;
    await traceWorkerDelivery('model', { runId }, async () => {
      const result = await traceWorkerModel({ runId, stepId }, cancel.signal, async () => { executions++; return model; });
      expect(result).toBe(model);
      await expect(traceWorkerTool({ runId, stepId }, async () => { throw error; })).rejects.toBe(error);
      return { status: 'succeeded' as const };
    });
    cancel.abort();
    await expect(traceWorkerModel({ runId }, cancel.signal, async () => { throw error; })).rejects.toBe(error);
    await traceWorkerTool({ runId: 'private user supplied value' }, async () => ({ error: 'private tool response' }));
    await sdk.shutdown();
    expect(executions).toBe(1);
    const root = spans.find(s => s.name === 'ocean.worker.model_delivery')!;
    const modelSpan = spans.find(s => s.name === 'ocean.model.call' && s.parentId === root.spanId)!;
    const failedTool = spans.find(s => s.name === 'ocean.tool.execute' && s.parentId === root.spanId)!;
    expect(modelSpan.traceId).toBe(root.traceId);
    expect(modelSpan.attrs).toMatchObject({ 'ocean.run.id': runId, 'ocean.step.id': stepId, 'gen_ai.operation.name': 'chat', 'gen_ai.usage.input_tokens': 42, 'gen_ai.usage.output_tokens': 7, 'ocean.operation.outcome': 'succeeded' });
    expect(failedTool.status).toBe(SpanStatusCode.ERROR);
    expect(spans.some(s => s.attrs['ocean.operation.outcome'] === 'cancelled')).toBe(true);
    expect(spans.filter(s => s.name === 'ocean.tool.execute').some(s => !('ocean.run.id' in s.attrs) && s.status === SpanStatusCode.ERROR)).toBe(true);
    expect(JSON.stringify(spans)).not.toContain('private');
  });
});
