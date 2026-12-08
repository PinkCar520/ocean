import { Inject, Injectable } from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';
import {
  leasedRunJobSchema,
  runRequestedMessageSchema,
  toolRequestedMessageSchema,
  type LeasedRunJob,
  type RunRequestedMessage,
  type ToolRequestedMessage,
} from '@ocean/contracts';

import { trace, isSpanContextValid } from '@opentelemetry/api';

type TransactionClient = Prisma.TransactionClient;

// Persist only the fixed W3C v00 header, never baggage or tracestate.
function currentTraceparent(): string | undefined {
  try {
    const span = trace.getActiveSpan()?.spanContext();
    if (!span || !isSpanContextValid(span)) return undefined;
    return `00-${span.traceId}-${span.spanId}-${(span.traceFlags & 1).toString(16).padStart(2, '0')}`;
  } catch { return undefined; }
}

export function validTraceparent(value: unknown): value is string {
  return typeof value === 'string' && /^00-(?!0{32}-)[a-f0-9]{32}-(?!0{16}-)[a-f0-9]{16}-0[01]$/.test(value);
}

interface ClaimedOutboxRow {
  id: string;
  topic: string;
  payload: Prisma.JsonValue;
  traceparent?: string | null;
  attempts: number;
  lockedAt: Date;
  priorityRank: number;
  createdAt: Date;
}

@Injectable()
export class OutboxService {
  constructor(@Inject('PRISMA_CLIENT') private readonly prisma: PrismaClient) {}

  async enqueueRunRequested(
    transaction: TransactionClient,
    message: RunRequestedMessage,
    priorityRank = 1,
  ): Promise<void> {
    const payload = runRequestedMessageSchema.parse(message);
    await transaction.outboxEvent.create({
      data: {
        topic: 'run.requested',
        aggregateType: 'AgentRun',
        aggregateId: payload.runId,
        payload,
        traceparent: currentTraceparent(),
        priorityRank,
      },
    });
  }

  async enqueueToolRequested(
    transaction: TransactionClient,
    message: ToolRequestedMessage,
    priorityRank = 1,
  ): Promise<void> {
    const payload = toolRequestedMessageSchema.parse(message);
    await transaction.outboxEvent.create({
      data: {
        topic: 'tool.requested',
        aggregateType: 'AgentRun',
        aggregateId: payload.runId,
        payload: payload as Prisma.InputJsonValue,
        traceparent: currentTraceparent(),
        priorityRank,
      },
    });
  }

  async claimRunRequests(
    workerId: string,
    limit = 10,
    leaseMs = 30_000,
  ): Promise<LeasedRunJob[]> {
    const safeLimit = Math.max(1, Math.min(limit, 100));
    const safeLeaseMs = Math.max(1_000, leaseMs);
    const rows = await this.prisma.$queryRaw<ClaimedOutboxRow[]>(Prisma.sql`
      WITH candidates AS (
        SELECT "id"
        FROM "outbox_events"
        WHERE "topic" IN ('run.requested', 'tool.requested')
          AND "status" = 'pending'
          AND "availableAt" <= NOW()
          AND ("lockedAt" IS NULL OR "lockedAt" < NOW() - (${safeLeaseMs} * INTERVAL '1 millisecond'))
          AND NOT EXISTS (
            SELECT 1 FROM agent_runs r WHERE r.id = outbox_events."aggregateId" AND r."parentRunId" IS NOT NULL
              AND r.status NOT IN ('succeeded', 'failed', 'cancelled')
              AND r.metadata->'inlineMcpOwner'->>'workerId' <> ${workerId}
              AND CASE WHEN jsonb_typeof(r.metadata->'inlineMcpOwner'->'leaseUntil') = 'number'
                THEN (r.metadata->'inlineMcpOwner'->>'leaseUntil')::numeric > extract(epoch from clock_timestamp()) * 1000
                ELSE false END
          )
        ORDER BY "priorityRank", "createdAt"
        FOR UPDATE SKIP LOCKED
        LIMIT ${safeLimit}
      ),
      claimed AS (
        UPDATE "outbox_events" AS event
        SET "lockedAt" = NOW(), "lockedBy" = ${workerId}, "attempts" = "attempts" + 1
        FROM candidates
        WHERE event."id" = candidates."id"
        RETURNING event."id", event."topic", event."payload", event."traceparent", event."attempts", event."lockedAt", event."priorityRank", event."createdAt"
      )
      SELECT * FROM claimed
      ORDER BY "priorityRank", "createdAt"
    `);

    return rows.map((row) =>
      leasedRunJobSchema.parse({
        id: row.id,
        topic: row.topic,
        payload: row.payload,
        ...(validTraceparent(row.traceparent) ? { traceparent: row.traceparent } : {}),
        attempts: row.attempts,
        lockedAt: row.lockedAt.toISOString(),
      }),
    );
  }

  async markProcessed(id: string, workerId: string, attempt: number): Promise<boolean> {
    const result = await this.prisma.outboxEvent.updateMany({
      where: { id, status: 'pending', lockedBy: workerId, attempts: attempt },
      data: {
        status: 'processed',
        processedAt: new Date(),
        lockedAt: null,
        lockedBy: null,
      },
    });
    return result.count === 1;
  }

  /** Refresh the heartbeat timestamp using the same DB clock as the lease
   * reader. The age predicate adds the lease interval exactly once. */
  async renewLease(id: string, workerId: string, leaseMs: number, attempt: number): Promise<boolean> {
    const safeLeaseMs = Math.max(1_000, leaseMs);
    const updated = await this.prisma.$executeRaw(Prisma.sql`
      UPDATE outbox_events SET "lockedAt" = clock_timestamp()
      WHERE id = ${id} AND status = 'pending' AND "lockedBy" = ${workerId} AND attempts = ${attempt}
        AND "lockedAt" > clock_timestamp() - (${safeLeaseMs} * INTERVAL '1 millisecond')
    `);
    return updated === 1;
  }

  async markFailed(
    id: string,
    workerId: string,
    error: string,
    retryDelayMs: number,
    attempt: number,
  ): Promise<boolean> {
    const result = await this.prisma.outboxEvent.updateMany({
      where: { id, status: 'pending', lockedBy: workerId, attempts: attempt },
      data: {
        lastError: error.slice(0, 10_000),
        availableAt: new Date(Date.now() + Math.max(1_000, retryDelayMs)),
        lockedAt: null,
        lockedBy: null,
      },
    });
    return result.count === 1;
  }
}
