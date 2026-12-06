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
  name: string, attributes: Attributes, work: (span?: Span) => Promise<T>,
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
  const invoke = () => execution ??= Promise.resolve().then(() => work(span));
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

type ContextHost = 'cli' | 'worker';
type ContextKind = 'inline' | 'current_tool_history' | 'session_history';
type CompactionStrategy = 'none' | 'microcompact' | 'summary' | 'fallback' | 'cached';
type ContextAccounting = 'local_estimate' | 'provider_prefix_plus_estimate';

export interface ContextCompactionObservation {
  strategy: CompactionStrategy;
  beforeTokens?: number;
  afterTokens?: number;
  budgetTokens?: number;
  accounting: ContextAccounting;
  cachedContext?: boolean;
}

/** Deliberately separate context size estimates from provider-reported billable usage.
 *  The reporter belongs to this exact span, even if context propagation is unavailable.
 *  No prompt, summary, fingerprint, scope name, file path or tool receipt is accepted. */
export function traceContextCompaction<T>(
  host: ContextHost, kind: ContextKind, signal: AbortSignal | undefined,
  work: (report: (evidence: ContextCompactionObservation) => void) => Promise<T>,
  ids?: Identity,
): Promise<T> {
  return withSpan('ocean.context.compact', {
    ...(ids ? identityAttrs(ids) : {}), 'ocean.host': host, 'ocean.context.kind': kind,
  }, span => work(evidence => observe(() => {
    if (!span?.isRecording()) return;
    if (!['none', 'microcompact', 'summary', 'fallback', 'cached'].includes(evidence.strategy)) return;
    if (!['local_estimate', 'provider_prefix_plus_estimate'].includes(evidence.accounting)) return;
    const attrs: Attributes = {
      'ocean.context.strategy': evidence.strategy,
      'ocean.context.accounting': evidence.accounting,
    };
    if (typeof evidence.cachedContext === 'boolean') attrs['ocean.context.cached'] = evidence.cachedContext;
    for (const [key, value] of [
      ['ocean.context.before_tokens_estimate', evidence.beforeTokens],
      ['ocean.context.after_tokens_estimate', evidence.afterTokens],
      ['ocean.context.budget_tokens', evidence.budgetTokens],
    ] as const) {
      if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) attrs[key] = value;
    }
    span.setAttributes(attrs);
  })), span => outcome(span, signal?.aborted ? 'cancelled' : 'succeeded'), signal);
}

/** One span for an actual summarizer invocation, not for cache lookup or
 *  the main model call. Observe usage already returned by the existing adapter. */
export function traceContextSummary<T>(
  host: ContextHost, signal: AbortSignal | undefined, work: () => Promise<T>,
  usage: (value: T) => Usage | undefined, ids?: Identity,
): Promise<T> {
  return withSpan('ocean.context.summarize', {
    ...(ids ? identityAttrs(ids) : {}), 'ocean.host': host,
    'gen_ai.operation.name': 'chat', 'ocean.model.purpose': 'context_compaction',
  }, work, (span, value) => {
    outcome(span, signal?.aborted ? 'cancelled' : 'succeeded');
    const reported = usage(value);
    for (const [key, tokens] of [
      ['gen_ai.usage.input_tokens', reported?.inputTokens],
      ['gen_ai.usage.output_tokens', reported?.outputTokens],
    ] as const) {
      if (typeof tokens === 'number' && Number.isSafeInteger(tokens) && tokens >= 0)
        observe(() => span.setAttribute(key, tokens));
    }
  }, signal);
}

/** Observe only bounded permission outcomes, never policy rules or tool inputs. */
export function recordPermissionDecision(host: 'core' | 'worker', ids: Identity, action: unknown): void {
  observe(() => {
    if (action !== 'allow' && action !== 'deny' && action !== 'ask') return;
    trace.getActiveSpan()?.addEvent('ocean.permission.decision', {
      ...identityAttrs(ids), 'ocean.permission.host': host, 'ocean.permission.action': action,
    });
  });
}

/** CLI/Core approval wait is an actual local operation. A verdict is not final authorization. */
export function traceApprovalWait<T>(ids: Identity, work: () => Promise<T>): Promise<T> {
  return withSpan('ocean.approval.wait', { ...identityAttrs(ids), 'ocean.approval.host': 'core' }, work,
    (span, value) => {
      const kind = value && typeof value === 'object' && 'kind' in value ? value.kind : undefined;
      const result = value === true || kind === 'permission_update_allow' || kind === 'command_allow' || kind === 'skill_activation_allow'
        ? 'allow' : kind === 'explicit_denial' ? 'deny' : 'not_granted';
      span.setAttribute('ocean.approval.verdict', result);
      outcome(span, 'succeeded');
    });
}

/** A Worker gate is a delivery-local observation, not a span across user wait or a new approval. */
export function recordApprovalGate(ids: Identity, gate: { executable: boolean; rejected?: boolean }): void {
  observe(() => trace.getActiveSpan()?.addEvent('ocean.approval.gate', {
    ...identityAttrs(ids), 'ocean.approval.host': 'worker',
    'ocean.approval.gate_state': gate.executable ? 'executable' : gate.rejected ? 'rejected' : 'not_executable',
  }));
}
