import { Prisma } from '@prisma/client';
import type { LeasedRunJob } from '@ocean/contracts';

export class LostRunOwnership extends Error {}
// Both model and tool workers share this lease fence. Recheck membership on
// every durable transition so a revoked member cannot resume an existing Run.
const organizationAccess = Prisma.sql`EXISTS (
  SELECT 1 FROM spaces scope WHERE scope.id = r."spaceId"
    AND (scope."organizationId" IS NULL OR EXISTS (
      SELECT 1 FROM organization_memberships member
      WHERE member."organizationId" = scope."organizationId" AND member."userId" = r."userId"
    ))
)`;

export async function claimRun(tx: Prisma.TransactionClient, job: LeasedRunJob, token: string, leaseMs: number): Promise<boolean> {
  const rows = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    UPDATE agent_runs r SET "executionToken" = ${token}, "executionJobId" = ${job.id}, "executionAttempt" = ${job.attempts}
    WHERE r.id = ${job.payload.runId} AND r."userId" = ${job.payload.userId}
      AND r.status IN ('queued', 'running')
      AND ${organizationAccess}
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
      AND ${organizationAccess}
      AND EXISTS (SELECT 1 FROM outbox_events e WHERE e.id = ${job.id} AND e.status = 'pending'
        AND e.attempts = ${job.attempts} AND e."lockedAt" > clock_timestamp() - (${leaseMs} * INTERVAL '1 millisecond'))
    FOR UPDATE OF r
  `);
  if (rows.length !== 1) throw new LostRunOwnership('Run execution ownership or lease lost');
}
