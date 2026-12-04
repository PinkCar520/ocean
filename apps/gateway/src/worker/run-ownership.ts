import { Prisma } from '@prisma/client';
import type { LeasedRunJob } from '@ocean/contracts';

export class LostRunOwnership extends Error {}
export async function claimRun(tx: Prisma.TransactionClient, job: LeasedRunJob, token: string, leaseMs: number): Promise<boolean> {
  const rows = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    UPDATE agent_runs r SET "executionToken" = ${token}, "executionJobId" = ${job.id}, "executionAttempt" = ${job.attempts}
    WHERE r.id = ${job.payload.runId} AND r."userId" = ${job.payload.userId}
      AND r.status IN ('queued', 'running')
      AND EXISTS (SELECT 1 FROM outbox_events e WHERE e.id = ${job.id} AND e.status = 'pending'
        AND e.attempts = ${job.attempts} AND e."lockedAt" > clock_timestamp() - (${leaseMs} * INTERVAL '1 millisecond'))
      AND (r."executionToken" IS NULL OR NOT EXISTS (
        SELECT 1 FROM outbox_events old WHERE old.id = r."executionJobId" AND old.status = 'pending'
        AND old."lockedAt" > clock_timestamp() - (${leaseMs} * INTERVAL '1 millisecond')
        AND old.attempts = r."executionAttempt"))
    RETURNING r.id
  `);
  return rows.length === 1;
}

export async function verifyRun(tx: Prisma.TransactionClient, job: LeasedRunJob, token: string, leaseMs: number): Promise<void> {
  const rows = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    SELECT r.id FROM agent_runs r WHERE r.id = ${job.payload.runId} AND r."executionToken" = ${token}
      AND EXISTS (SELECT 1 FROM outbox_events e WHERE e.id = ${job.id} AND e.status = 'pending'
        AND e.attempts = ${job.attempts} AND e."lockedAt" > clock_timestamp() - (${leaseMs} * INTERVAL '1 millisecond'))
    FOR UPDATE OF r
  `);
  if (rows.length !== 1) throw new LostRunOwnership('Run execution ownership or lease lost');
}

/** Startup recovery is a competing owner, not an exception to lease fencing. */
export async function lockStaleRunForRecovery(
  tx: Prisma.TransactionClient, run: { id: string; userId: string }, cutoff: Date, leaseMs: number,
): Promise<boolean> {
  const [current] = await tx.$queryRaw<Array<{
    executionToken: string | null; executionJobId: string | null; executionAttempt: number | null;
  }>>(Prisma.sql`
    SELECT "executionToken", "executionJobId", "executionAttempt"
    FROM agent_runs
    WHERE id = ${run.id} AND "userId" = ${run.userId} AND status = 'running' AND "updatedAt" < (${cutoff.toISOString()}::timestamptz AT TIME ZONE 'UTC')
    FOR UPDATE
  `);
  if (!current) return false;
  if (!current.executionToken || !current.executionJobId || current.executionAttempt === null) return true;
  // Lock the delivery even if it looks expired: a concurrent heartbeat
  // cannot refresh it between the lease check and clearing Run ownership.
  const [delivery] = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    SELECT id FROM outbox_events WHERE id = ${current.executionJobId} FOR UPDATE
  `);
  if (!delivery) return true;
  const [live] = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    SELECT e.id FROM outbox_events e
    WHERE e.id = ${delivery.id} AND e.status = 'pending'
      AND e.attempts = ${current.executionAttempt}
      AND e."lockedAt" > clock_timestamp() - (${leaseMs} * INTERVAL '1 millisecond')
  `);
  return !live;
}
