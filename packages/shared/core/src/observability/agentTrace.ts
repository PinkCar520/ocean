import { context, trace, SpanStatusCode, type Span, type Attributes } from '@opentelemetry/api';

// Ocean's explicitly selected, content-free GenAI attribute subset. Do not
// treat a Worker delivery as the whole Agent run or a port call as a provider
// network span. The version is the mapping profile, not full spec compliance.
const scope = 'ocean.agent';
const version = '1.0.0';
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

type Identity = { runId: string; stepId?: string; jobId?: string; sessionId?: string };
type Usage = { inputTokens?: number; outputTokens?: number };

function identityAttrs(ids: Identity): Attributes {
  const attrs: Attributes = {};
  if (uuid.test(ids.runId)) attrs['ocean.run.id'] = ids.runId;
  if (ids.stepId && uuid.test(ids.stepId)) attrs['ocean.step.id'] = ids.stepId;
  if (ids.jobId && uuid.test(ids.jobId)) attrs['ocean.job.id'] = ids.jobId;
  if (ids.sessionId && uuid.test(ids.sessionId)) attrs['ocean.session.id'] = ids.sessionId;
  return attrs;
}

function observe(fn: () => void): void {
  try { fn(); } catch { /* instrumentation is not execution authority */ }
}

function outcome(span: Span, value: 'succeeded' | 'failed' | 'cancelled'): void {
  observe(() => span.setAttribute('ocean.operation.outcome', value));
  if (value === 'failed') {
    observe(() => span.setAttribute('error.type', 'operation_failed'));
    observe(() => span.setStatus({ code: SpanStatusCode.ERROR }));
  }
}

async function withSpan<T>(
  name: string, attributes: Attributes, work: () => Promise<T>,
  completed: (span: Span, value: T) => void, signal?: AbortSignal,
): Promise<T> {
  let span: Span;
  try {
    span = trace.getTracer(scope, version).startSpan(name, { attributes });
  } catch {
    return work();
  }
  let execution: Promise<T> | undefined;
  // Context setup failure must not cause an already-started side effect to run twice.
  const invoke = () => execution ??= Promise.resolve().then(work);
  try {
    try {
      context.with(trace.setSpan(context.active(), span), invoke);
    } catch {
      // No dependency on telemetry availability.
    }
    const value = await invoke();
    observe(() => completed(span, value));
    return value;
  } catch (error) {
    outcome(span, signal?.aborted ? 'cancelled' : 'failed');
    throw error; // Preserve exact error identity; never record its message/stack.
  } finally {
    observe(() => span.end());
  }
}

export function traceWorkerDelivery<T extends { status: 'succeeded' | 'failed' }>(
  kind: 'model' | 'tool', ids: Identity, work: () => Promise<T>,
): Promise<T> {
  return withSpan('ocean.worker.' + kind + '_delivery', { ...identityAttrs(ids), 'ocean.host': 'worker' }, work,
    (span, value) => outcome(span, value.status));
}

export function traceWorkerModel<T extends { usage?: Usage }>(
  ids: Identity, signal: AbortSignal, work: () => Promise<T>,
): Promise<T> {
  return withSpan('ocean.model.call', { ...identityAttrs(ids), 'ocean.host': 'worker', 'gen_ai.operation.name': 'chat' }, work,
    (span, value) => {
      for (const [key, tokens] of [
        ['gen_ai.usage.input_tokens', value.usage?.inputTokens],
        ['gen_ai.usage.output_tokens', value.usage?.outputTokens],
      ] as const) {
        if (typeof tokens === 'number' && Number.isSafeInteger(tokens) && tokens >= 0)
          observe(() => span.setAttribute(key, tokens));
      }
      outcome(span, signal.aborted ? 'cancelled' : 'succeeded');
    }, signal);
}

export function traceWorkerTool<T>(ids: Identity, work: () => Promise<T>): Promise<T> {
  return withSpan('ocean.tool.execute', { ...identityAttrs(ids), 'ocean.host': 'worker', 'gen_ai.operation.name': 'execute_tool' }, work,
    (span, value) => outcome(span, value && typeof value === 'object' && 'error' in value ? 'failed' : 'succeeded'));
}

/** Inline CLI execution, including nested subagent runs; never create a second state machine. */
export function traceCliRun<T>(ids: Identity, signal: AbortSignal | undefined, work: () => Promise<T>): Promise<T> {
  return withSpan('ocean.agent.run', { ...identityAttrs(ids), 'ocean.host': 'cli' }, work,
    span => outcome(span, signal?.aborted ? 'cancelled' : 'succeeded'), signal);
}

export function traceCliModel<T>(ids: Identity, signal: AbortSignal | undefined, work: () => Promise<T>): Promise<T> {
  return withSpan('ocean.model.call', { ...identityAttrs(ids), 'ocean.host': 'cli', 'gen_ai.operation.name': 'chat' }, work,
    span => outcome(span, signal?.aborted ? 'cancelled' : 'succeeded'), signal);
}

export function traceCliTool<T>(ids: Identity, work: () => Promise<T>): Promise<T> {
  return withSpan('ocean.tool.execute', { ...identityAttrs(ids), 'ocean.host': 'cli', 'gen_ai.operation.name': 'execute_tool' }, work,
    (span, value) => outcome(span, value && typeof value === 'object' && 'error' in value ? 'failed' : 'succeeded'));
}

/** Usage is reported by the provider, not estimated from content. No added awaits. */
export function recordAgentUsage(usage: Usage | undefined): void {
  observe(() => {
    const span = trace.getActiveSpan();
    if (!span?.isRecording()) return;
    for (const [key, tokens] of [
      ['gen_ai.usage.input_tokens', usage?.inputTokens],
      ['gen_ai.usage.output_tokens', usage?.outputTokens],
    ] as const) {
      if (typeof tokens === 'number' && Number.isSafeInteger(tokens) && tokens >= 0)
        span.setAttribute(key, tokens);
    }
  });
}
