import { Prisma, PrismaClient } from '@prisma/client';
import { replayRuntime } from '@ocean/core';
import { PrismaRuntimeEventStore } from '../run/runtime-event-store';

/**
 * A trusted, query-only provider adapter. Implementations MUST NOT invoke the
 * original operation: reconciliation cannot safely repeat external side effects.
 */
export interface ToolOutcomeQueryAdapter {
  query(identity: {
    runId: string;
    stepId: string;
    toolName: string;
    idempotencyKey: string;
    input: Record<string, unknown>;
  }): Promise<
    | { status: 'unknown' }
    | { status: 'succeeded'; idempotencyKey: string; output: unknown }
    | { status: 'failed'; idempotencyKey: string; error: string }
  >;
}

export type ReconciliationStatus = 'unknown' | 'succeeded' | 'failed' | 'unsupported' | 'conflict';

/**
 * Reconciles persisted outcome-unknown steps without calling tool.execute.
 * Callers can schedule this for unknown steps after a worker interruption.
 * Only provider-verified terminal receipts may change the step; the enclosing
 * Run remains failed until a separate, explicit recovery policy is applied.
 */
export class ToolOutcomeReconciler {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly adapters: ReadonlyMap<string, ToolOutcomeQueryAdapter>,
  ) {}

  async reconcile(stepId: string): Promise<ReconciliationStatus> {
    const step = await this.prisma.runStep.findUnique({ where: { id: stepId } });
    if (!step) return 'unsupported';
    if (step.status === 'succeeded' || step.status === 'failed') return step.status;
    if (step.kind !== 'tool_call' || step.status !== 'unknown' || !step.idempotencyKey) return 'unsupported';
    const payload = step.input;
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return 'unsupported';
    const toolName = (payload as Record<string, unknown>).name;
    const input = (payload as Record<string, unknown>).input;
    if (typeof toolName !== 'string' || !input || typeof input !== 'object' || Array.isArray(input)) return 'unsupported';
    const adapter = this.adapters.get(toolName);
    if (!adapter) return 'unsupported';
    const invocationId = (payload as Record<string, unknown>).id;
    const replaced = (payload as Record<string, unknown>).hookUpdatedInput === true;
    const history = typeof invocationId === 'string'
      ? await new PrismaRuntimeEventStore(this.prisma).read(step.runId)
      : [];
    const claim = history.find(event => event.type === 'tool.prepared' && event.invocation.id === invocationId);
    if (claim?.type === 'tool.prepared' && claim.invocation.toolName !== toolName) return 'conflict';
    if (replaced && !claim) return 'unsupported';
    const actualInput = claim?.type === 'tool.prepared' ? claim.invocation.input : input;
    if (!actualInput || typeof actualInput !== 'object' || Array.isArray(actualInput)) return 'unsupported';
    const proof = await adapter.query({
      runId: step.runId, stepId: step.id, toolName,
      idempotencyKey: step.idempotencyKey,
      input: actualInput as Record<string, unknown>,
    });
    if (proof.status === 'unknown') return 'unknown';
    if (proof.idempotencyKey !== step.idempotencyKey) {
      throw new Error('Provider outcome idempotency key mismatch');
    }
    const data = proof.status === 'succeeded'
      ? { status: 'succeeded' as const, output: JSON.parse(JSON.stringify(proof.output ?? null)) as Prisma.InputJsonValue, error: null, completedAt: new Date() }
      : { status: 'failed' as const, error: proof.error, completedAt: new Date() };
    return this.prisma.$transaction(async tx => {
      // Same order as cancellation and explicit retry: lock the Run before
      // changing a tool receipt or its Core stream. The provider query has
      // already completed and never holds the database transaction open.
      const rows = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM agent_runs WHERE id = ${step.runId} FOR UPDATE
      `;
      if (!rows.length) return 'conflict';
      const store = new PrismaRuntimeEventStore(tx);
      let revision: number | undefined;
      if (typeof invocationId === 'string') {
        const events = await store.read(step.runId);
        const current = events.find(event => event.type === 'tool.prepared' && event.invocation.id === invocationId);
        if (claim?.type === 'tool.prepared' || current) {
          if (claim?.type !== 'tool.prepared' || current?.type !== 'tool.prepared' ||
              current.invocation.toolName !== claim.invocation.toolName ||
              current.invocation.inputDigest !== claim.invocation.inputDigest) return 'conflict';
          const runtime = replayRuntime(step.runId, events);
          // Older streams may not have the associated atomic unknown marker;
          // leave them untouched rather than guessing at their durable state.
          if (runtime.pendingTools[invocationId] !== 'unknown') return 'conflict';
          revision = runtime.revision;
        }
      }
      const changed = await tx.runStep.updateMany({
        where: { id: step.id, runId: step.runId, status: 'unknown', idempotencyKey: step.idempotencyKey,
          input: { equals: payload as Prisma.InputJsonObject } },
        data,
      });
      if (changed.count !== 1) return 'conflict';
      if (revision !== undefined && typeof invocationId === 'string') {
        await store.append(step.runId, revision, [{
          type: 'tool.reconciled', runId: step.runId, invocationId, outcome: proof.status,
          at: data.completedAt.toISOString(),
          result: data.status === 'succeeded' ? data.output : { error: data.error },
        }]);
      }
      return proof.status;
    });
  }
}
