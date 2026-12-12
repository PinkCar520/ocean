import { NodeSDK } from '@opentelemetry/sdk-node';
import { context, trace, SpanStatusCode } from '@opentelemetry/api';
import { traceWorkerDelivery, traceWorkerModel, traceWorkerTool } from './worker-trace';
import { createTraceSdk } from './otel-runtime';
import { traceProviderAttempt, recordProviderRetryScheduled, traceCliRun, recordSkillActivation, traceMcpOperation, traceSubagentExecution, recordSubagentLifecycle, recordSkillBindings, recordPermissionDecision, recordApprovalGate, recordApprovalLifecycle, recordToolAuthorization, recordApprovalCancellation, traceApprovalWait, traceContextCompaction, traceContextSummary } from '@ocean/core';

describe('content-free Worker OpenTelemetry', () => {
  const runId = '11111111-1111-4111-8111-111111111111';
  const stepId = '22222222-2222-4222-8222-222222222222';
  const spans: Array<{ name: string; traceId: string; spanId: string; parentId?: string; links: Array<{ traceId: string; spanId: string }>; attrs: Record<string, unknown>; status: number; events: Array<{ name: string; attributes?: Record<string, unknown> }> }> = [];
  let sdk: NodeSDK;

  beforeAll(() => {
    // Use the existing real SDK, in-memory exporter, and real context manager.
    sdk = new NodeSDK({
      autoDetectResources: false, instrumentations: [], metricReaders: [], logRecordProcessors: [],
      traceExporter: {
        export(batch, callback) {
          for (const s of batch) spans.push({
            name: s.name, traceId: s.spanContext().traceId, spanId: s.spanContext().spanId,
            parentId: s.parentSpanContext?.spanId, links: s.links.map(link => ({ traceId: link.context.traceId, spanId: link.context.spanId })), attrs: { ...s.attributes }, status: s.status.code, events: s.events.map(e => ({ name: e.name, attributes: e.attributes })),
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
    const live = new AbortController();
    await traceContextCompaction('worker', 'current_tool_history', live.signal, async report => {
      await traceContextSummary('worker', live.signal, async () => ({
        text: 'private summary', usage: { inputTokens: 25, outputTokens: 5 },
      }), result => result.usage, { runId, stepId });
      report({ strategy: 'summary', beforeTokens: 9000, afterTokens: 3000, budgetTokens: 8192, accounting: 'local_estimate', cachedContext: false });
    }, { runId, stepId });
    await expect(traceContextCompaction('worker', 'session_history', live.signal, async () => { throw error; })).rejects.toBe(error);
    await traceContextCompaction('worker', 'session_history', live.signal, async report => {
      report({ strategy: 'cached', beforeTokens: 100, afterTokens: -1, budgetTokens: Infinity, accounting: 'local_estimate', cachedContext: true });
    });
    await traceWorkerDelivery('tool', { runId }, async () => {
      recordPermissionDecision('worker', { runId }, 'ask');
      recordPermissionDecision('worker', { runId }, 'private invalid action');
      recordApprovalGate({ runId }, { executable: false });
      recordApprovalGate({ runId }, { executable: true });
      recordApprovalGate({ runId }, { executable: false, rejected: true });
      recordPermissionDecision('core', { runId }, 'deny');
      let calls = 0;
      const verdict = { kind: 'explicit_denial' as const, hidden: 'private detail' };
      expect(await traceApprovalWait({ runId }, async () => { calls++; return verdict; })).toBe(verdict);
      expect(calls).toBe(1);
      await traceApprovalWait({ runId }, async () => true);
      await expect(traceApprovalWait({ runId }, async () => { throw error; })).rejects.toBe(error);
      return { status: 'succeeded' as const };
    });
    recordApprovalLifecycle('gateway', { runId }, 'approved', stepId, new Date(1000), new Date(3500));
    recordApprovalLifecycle('worker', { runId, invocationId: 'private invalid invocation' }, 'requested', 'private invalid identifier');
    recordApprovalLifecycle('gateway', undefined, 'rejected', stepId, new Date(1000), new Date(1100));
    recordApprovalLifecycle('gateway', { runId }, 'expired', stepId, new Date(3500), new Date(1000));
    await traceWorkerTool({ runId, stepId }, async () => { recordToolAuthorization('worker', { runId, stepId, invocationId: stepId }, 'approval'); return {}; });
    recordApprovalCancellation('gateway', { runId }, 3);
    recordApprovalCancellation('gateway', { runId }, 0);
    recordApprovalCancellation('worker', { runId }, -1);
    await traceWorkerDelivery('tool', { runId }, async () => {
      recordSkillActivation('worker', { runId }, 'invoked');
      recordSkillBindings({ runId }, 'preloaded', 2);
      recordSkillBindings({ runId }, 'selected', 0);
      recordSubagentLifecycle('worker', runId, stepId, stepId, 'queued');
      recordSubagentLifecycle('gateway', runId, stepId, stepId, 'succeeded');
      recordSubagentLifecycle('gateway', runId, 'private invalid id', stepId, 'failed');
      for (const operation of ['list_tools', 'list_prompts', 'get_prompt', 'list_resources', 'list_resource_templates', 'read_resource'] as const) {
        const response = { content: 'private protocol payload' };
        expect(await traceMcpOperation('cli', operation, async () => response)).toBe(response);
      }
      const reply = { isError: true, content: 'private MCP response' };
      expect(await traceMcpOperation('gateway', 'call_tool', async () => reply)).toBe(reply);
      await expect(traceMcpOperation('cli', 'connect', async () => { throw error; })).rejects.toBe(error);
      await traceSubagentExecution(stepId, undefined, async () => traceWorkerTool({ runId }, async () => ({})));
      return { status: 'succeeded' as const };
    });
    const delegatedId = 'ab'.repeat(32);
    await traceSubagentExecution(delegatedId, undefined, () => traceCliRun({ runId, sessionId: delegatedId }, undefined, async () => ({}), true));
    await traceCliRun({ runId, sessionId: delegatedId }, undefined, async () => ({}));
    await traceSubagentExecution('private arbitrary session', undefined, async () => ({}));
    await traceCliRun({ runId, sessionId: 'private arbitrary session' }, undefined, async () => ({}), true);
    const producer = '00-11111111111111111111111111111111-2222222222222222-01';
    await traceWorkerDelivery('model', { runId, jobId: stepId }, async () => ({ status: 'succeeded' as const }), producer);
    await traceWorkerDelivery('tool', { runId, jobId: stepId }, async () => ({ status: 'succeeded' as const }), 'private invalid traceparent');
    const providerError = new Error('private provider credential canary');
    await traceWorkerDelivery('model', { runId }, async () => {
      await expect(traceProviderAttempt('cli', 1, undefined, async () => { throw providerError; })).rejects.toBe(providerError);
      recordProviderRetryScheduled('cli', 1, 0);
      await traceProviderAttempt('cli', 2, undefined, async () => 'private provider output');
      return { status: 'succeeded' as const };
    });
    await sdk.shutdown();
    const attempts = spans.filter(s => s.name === 'ocean.provider.attempt');
    expect(attempts).toHaveLength(2);
    expect(attempts.map(s => s.attrs['ocean.provider.attempt'])).toEqual([1, 2]);
    expect(attempts.map(s => s.attrs['ocean.operation.outcome'])).toEqual(['failed', 'succeeded']);
    expect(attempts[0].parentId).toBe(attempts[1].parentId);
    const retryParent = spans.find(s => s.spanId === attempts[0].parentId)!;
    expect(retryParent.events).toContainEqual(expect.objectContaining({ name: 'ocean.provider.retry_scheduled', attributes: expect.objectContaining({ 'ocean.provider.attempt': 1, 'ocean.provider.retry_delay_ms': 0 }) }));
    expect(JSON.stringify(attempts)).not.toContain('private provider');
    const linked = spans.find(s => s.name === 'ocean.worker.model_delivery' && s.attrs['ocean.job.id'] === stepId)!;
    expect(linked.links).toEqual([{ traceId: '11111111111111111111111111111111', spanId: '2222222222222222' }]);
    expect(linked.traceId).not.toBe(linked.links[0].traceId);
    expect(spans.find(s => s.name === 'ocean.worker.tool_delivery' && s.attrs['ocean.job.id'] === stepId)?.links).toEqual([]);
    const delegated = spans.find(s => s.name === 'ocean.subagent.execute' && s.attrs['ocean.child.session.id'] === delegatedId)!;
    expect(delegated).toBeDefined();
    const delegatedRun = spans.find(s => s.name === 'ocean.agent.run' && s.parentId === delegated.spanId)!;
    expect(delegatedRun.attrs['ocean.session.id']).toBe(delegatedId);
    expect(spans.filter(s => s.name === 'ocean.agent.run' && s.attrs['ocean.session.id'] === delegatedId)).toHaveLength(1);
    expect(spans.filter(s => s.name === 'ocean.subagent.execute' && s.attrs['ocean.child.session.id'] === undefined)).toHaveLength(1);
    for (const operation of ['list_tools', 'list_prompts', 'get_prompt', 'list_resources', 'list_resource_templates', 'read_resource'])
      expect(spans.filter(s => s.name === 'ocean.mcp.' + operation)).toHaveLength(1);
    const child = spans.find(s => s.name === 'ocean.subagent.execute')!;
    expect(child.attrs['ocean.child.session.id']).toBe(stepId);
    expect(spans.some(s => s.name === 'ocean.tool.execute' && s.parentId === child.spanId)).toBe(true);
    expect(spans.find(s => s.name === 'ocean.mcp.call_tool')?.status).toBe(SpanStatusCode.ERROR);
    expect(spans.find(s => s.name === 'ocean.mcp.connect')?.status).toBe(SpanStatusCode.ERROR);
    expect(spans.some(s => s.events.some(e => e.name === 'ocean.skill.activated'))).toBe(true);
    const childLifecycle = spans.filter(s => s.name === 'ocean.subagent.lifecycle');
    expect(childLifecycle.map(s => s.attrs['ocean.subagent.state'])).toEqual(['queued', 'succeeded']);
    expect(childLifecycle.every(s => s.attrs['ocean.run.id'] === runId && s.attrs['ocean.child.run.id'] === stepId)).toBe(true);
    const bindings = spans.flatMap(s => s.events).filter(e => e.name === 'ocean.skill.bindings_verified');
    expect(bindings).toHaveLength(1);
    expect(bindings[0].attributes).toMatchObject({ 'ocean.skill.mode': 'preloaded', 'ocean.skill.count': 2 });
    const cancellations = spans.filter(s => s.name === 'ocean.approval.cancel_batch');
    expect(cancellations).toHaveLength(1);
    expect(cancellations[0].attrs).toMatchObject({ 'ocean.run.id': runId, 'ocean.approval.cancelled_count': 3 });
    const lifecycle = spans.filter(s => s.name === 'ocean.approval.lifecycle');
    expect(lifecycle).toHaveLength(4);
    expect(lifecycle.find(s => s.attrs['ocean.approval.state'] === 'rejected')?.attrs).toMatchObject({ 'ocean.approval.wait_ms': 100 });
    expect(lifecycle.find(s => s.attrs['ocean.approval.state'] === 'rejected')?.attrs['ocean.run.id']).toBeUndefined();
    expect(lifecycle.find(s => s.attrs['ocean.approval.state'] === 'approved')?.attrs).toMatchObject({ 'ocean.approval.id': stepId, 'ocean.approval.wait_ms': 2500 });
    expect(lifecycle.find(s => s.attrs['ocean.approval.state'] === 'expired')?.attrs['ocean.approval.wait_ms']).toBeUndefined();
    expect(lifecycle.find(s => s.attrs['ocean.approval.state'] === 'requested')?.attrs['ocean.approval.id']).toBeUndefined();
    expect(spans.some(s => s.name === 'ocean.tool.execute' && s.events.some(e => e.name === 'ocean.tool.authorization' && e.attributes?.['ocean.authorization.source'] === 'approval' && e.attributes?.['ocean.tool.invocation.id'] === stepId))).toBe(true);
    const permissionRoot = spans.find(s => s.name === 'ocean.worker.tool_delivery')!;
    expect(permissionRoot.events.map(e => e.name)).toEqual(['ocean.permission.decision', 'ocean.approval.gate', 'ocean.approval.gate', 'ocean.approval.gate', 'ocean.permission.decision']);
    expect(permissionRoot.events.filter(e => e.name === 'ocean.approval.gate').map(e => e.attributes?.['ocean.approval.gate_state'])).toEqual(['not_executable', 'executable', 'rejected']);
    const waits = spans.filter(s => s.name === 'ocean.approval.wait');
    expect(waits).toHaveLength(3);
    expect(waits.every(s => s.parentId === permissionRoot.spanId)).toBe(true);
    expect(waits.map(s => s.attrs['ocean.approval.verdict'])).toEqual(['deny', 'allow', undefined]);
    expect(waits[2].status).toBe(SpanStatusCode.ERROR);
    expect(executions).toBe(1);
    const root = spans.find(s => s.name === 'ocean.worker.model_delivery')!;
    const modelSpan = spans.find(s => s.name === 'ocean.model.call' && s.parentId === root.spanId)!;
    const failedTool = spans.find(s => s.name === 'ocean.tool.execute' && s.parentId === root.spanId)!;
    expect(modelSpan.traceId).toBe(root.traceId);
    expect(modelSpan.attrs).toMatchObject({ 'ocean.run.id': runId, 'ocean.step.id': stepId, 'gen_ai.operation.name': 'chat', 'gen_ai.usage.input_tokens': 42, 'gen_ai.usage.output_tokens': 7, 'ocean.operation.outcome': 'succeeded' });
    expect(failedTool.status).toBe(SpanStatusCode.ERROR);
    expect(spans.some(s => s.attrs['ocean.operation.outcome'] === 'cancelled')).toBe(true);
    expect(spans.filter(s => s.name === 'ocean.tool.execute').some(s => !('ocean.run.id' in s.attrs) && s.status === SpanStatusCode.ERROR)).toBe(true);
    const compact = spans.find(s => s.name === 'ocean.context.compact' && s.attrs['ocean.context.strategy'] === 'summary')!;
    const summary = spans.find(s => s.name === 'ocean.context.summarize')!;
    expect(summary.parentId).toBe(compact.spanId);
    expect(summary.traceId).toBe(compact.traceId);
    expect(summary.attrs).toMatchObject({ 'gen_ai.usage.input_tokens': 25, 'gen_ai.usage.output_tokens': 5 });
    expect(compact.attrs).toMatchObject({ 'ocean.context.before_tokens_estimate': 9000, 'ocean.context.after_tokens_estimate': 3000, 'ocean.context.budget_tokens': 8192, 'ocean.context.accounting': 'local_estimate' });
    expect(compact.attrs['gen_ai.usage.input_tokens']).toBeUndefined();
    const cached = spans.find(s => s.attrs['ocean.context.strategy'] === 'cached')!;
    expect(cached.attrs['ocean.context.after_tokens_estimate']).toBeUndefined();
    expect(cached.attrs['ocean.context.budget_tokens']).toBeUndefined();
    expect(spans.some(s => s.name === 'ocean.context.compact' && s.status === SpanStatusCode.ERROR)).toBe(true);
    expect(JSON.stringify(spans)).not.toContain('private');
  });
});
