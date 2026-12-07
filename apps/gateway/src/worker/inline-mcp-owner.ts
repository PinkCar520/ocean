import { Prisma, type PrismaClient } from '@prisma/client';
import { TerminalToolError } from '../tool/tool.types';
const LEASE_MS = 30_000;

type InlineOwner = { workerId: string; leaseUntil: number; servers: string[] };

/** Caller holds the current Core/Outbox execution fence. Only a server-side
 * child Run can reserve affinity; no model or request-supplied owner. */
export async function bindInlineMcpOwner(tx: Prisma.TransactionClient, runId: string, userId: string, jobId: string, server: string) {
  const run = await tx.agentRun.findUnique({ where: { id: runId }, select: { userId: true, parentRunId: true, status: true, metadata: true } });
  const delivery = await tx.outboxEvent.findUnique({ where: { id: jobId }, select: { lockedBy: true } });
  if (!run?.parentRunId || run.userId !== userId || run.status !== 'running' || !delivery?.lockedBy)
    throw new TerminalToolError('Missing active inline MCP owner');
  const metadata = run.metadata as Prisma.JsonObject | null;
  const prior = metadata?.inlineMcpOwner as unknown as InlineOwner | undefined;
  const [clock] = await tx.$queryRaw<Array<{ now: bigint }>>(Prisma.sql`SELECT floor(extract(epoch from clock_timestamp()) * 1000)::bigint AS now`);
  const now = Number(clock.now);
  if (prior !== undefined && (!prior || prior.workerId !== delivery.lockedBy || !Number.isSafeInteger(prior.leaseUntil) || prior.leaseUntil <= now ||
      !Array.isArray(prior.servers) || prior.servers.length > 32 || prior.servers.some(id => typeof id !== 'string')))
    throw new TerminalToolError('Inline MCP session owner lost; start a new child Run');
  const servers = prior?.servers ?? [];
  const firstUse = !servers.includes(server);
  const owner: InlineOwner = { workerId: delivery.lockedBy, leaseUntil: now + LEASE_MS, servers: firstUse ? [...servers, server] : servers };
  await tx.agentRun.update({ where: { id: runId }, data: { metadata: { ...(metadata ?? {}), inlineMcpOwner: owner } as Prisma.InputJsonObject } });
  return { workerId: owner.workerId, firstUse };
}

/** Renew only a live, matching owner. Raw SQL avoids replacing concurrent
 * Run metadata or refreshing the stale-run recovery updatedAt timestamp. */
export async function renewInlineMcpOwner(db: PrismaClient, runId: string, userId: string, workerId: string): Promise<boolean> {
  const count = await db.$executeRaw(Prisma.sql`
    UPDATE agent_runs SET metadata = jsonb_set(metadata, '{inlineMcpOwner,leaseUntil}',
      to_jsonb(floor(extract(epoch from clock_timestamp()) * 1000)::bigint + ${LEASE_MS}))
    WHERE id = ${runId} AND "userId" = ${userId} AND "parentRunId" IS NOT NULL
      AND status NOT IN ('succeeded', 'failed', 'cancelled')
      AND metadata->'inlineMcpOwner'->>'workerId' = ${workerId}
      AND CASE WHEN jsonb_typeof(metadata->'inlineMcpOwner'->'leaseUntil') = 'number'
        THEN (metadata->'inlineMcpOwner'->>'leaseUntil')::numeric > extract(epoch from clock_timestamp()) * 1000
        ELSE false END
  `);
  return count === 1;
}
