import { randomBytes, randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { DeviceRpcBroker } from './device-rpc.broker';
import { DeviceRpcDispatcher } from '../chat/device-rpc.dispatcher';

// Opt in explicitly: every run creates and drops its own randomly named schema.
const integration = process.env.OCEAN_DEVICE_RPC_PG_TEST === '1' ? describe : describe.skip;
integration('device RPC against PostgreSQL', () => {
  const schema = `ocean_verify_${randomBytes(8).toString('hex')}`;
  const rootId = randomUUID();
  const workspaceSnapshot = {
    schemaVersion: 1,
    workspaceId: randomUUID(),
    workspaceRevision: 1,
    name: 'Device RPC integration',
    hostId: randomUUID(),
    platform: 'darwin',
    roots: [{ id: rootId, label: 'Root', path: '/workspace', role: 'primary', access: 'read_write' }],
    cwd: { rootId, relativePath: '.' },
    worktree: { enabled: false },
  };
  let admin: Pool;
  let pool: Pool;
  let prisma: PrismaClient;

  beforeAll(async () => {
    const url = new URL(process.env.DATABASE_URL ?? '');
    if (url.hostname === 'postgres') url.hostname = '127.0.0.1';
    if (!['127.0.0.1', 'localhost', '::1'].includes(url.hostname)) throw new Error('This test requires a local PostgreSQL server.');
    admin = new Pool({ connectionString: url.toString() });
    await admin.query(`CREATE SCHEMA "${schema}"`);
    await admin.query(`
      CREATE TABLE "${schema}"."users" ("id" TEXT PRIMARY KEY, "workId" TEXT NOT NULL UNIQUE);
      CREATE TABLE "${schema}"."workspaces" (
        "id" TEXT PRIMARY KEY, "userId" TEXT NOT NULL, "name" TEXT NOT NULL, "hostId" TEXT NOT NULL,
        "platform" TEXT NOT NULL, "roots" JSONB NOT NULL, "cwd" JSONB NOT NULL, "worktree" JSONB NOT NULL,
        "revision" INTEGER NOT NULL DEFAULT 1, "status" TEXT NOT NULL DEFAULT 'active',
        "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE "${schema}"."sessions" ("id" TEXT PRIMARY KEY, "userId" TEXT NOT NULL, "spaceId" TEXT NOT NULL, "workspaceId" TEXT);
      CREATE TABLE "${schema}"."agent_runs" ("id" TEXT PRIMARY KEY, "userId" TEXT NOT NULL, "spaceId" TEXT NOT NULL, "status" TEXT NOT NULL, "metadata" JSONB);
      CREATE TABLE "${schema}"."outbox_events" (
        "id" TEXT PRIMARY KEY, "topic" TEXT NOT NULL, "aggregateType" TEXT NOT NULL, "aggregateId" TEXT NOT NULL,
        "payload" JSONB NOT NULL, "traceparent" VARCHAR(55), "status" TEXT NOT NULL DEFAULT 'pending', "priorityRank" INTEGER NOT NULL DEFAULT 1,
        "availableAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "lockedAt" TIMESTAMP(3), "lockedBy" TEXT,
        "attempts" INTEGER NOT NULL DEFAULT 0, "lastError" TEXT, "processedAt" TIMESTAMP(3), "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      INSERT INTO "${schema}"."users" VALUES ('u', 'alice');
      INSERT INTO "${schema}"."agent_runs" VALUES ('r', 'u', 'work', 'running', '{"sessionId":"s"}');
    `);
    await admin.query(
      `INSERT INTO "${schema}"."workspaces" ("id", "userId", "name", "hostId", "platform", "roots", "cwd", "worktree", "revision")
       VALUES ($1, 'u', $2, $3, $4, $5, $6, $7, $8)`,
      [workspaceSnapshot.workspaceId, workspaceSnapshot.name, workspaceSnapshot.hostId, workspaceSnapshot.platform,
        JSON.stringify(workspaceSnapshot.roots), JSON.stringify(workspaceSnapshot.cwd),
        JSON.stringify(workspaceSnapshot.worktree), workspaceSnapshot.workspaceRevision],
    );
    await admin.query(
      `INSERT INTO "${schema}"."sessions" ("id", "userId", "spaceId", "workspaceId") VALUES ('s', 'u', 'work', $1)`,
      [workspaceSnapshot.workspaceId],
    );
    pool = new Pool({ connectionString: url.toString() });
    prisma = new PrismaClient({ adapter: new PrismaPg(pool, { schema }) });
  }, 15_000);

  afterAll(async () => {
    await prisma?.$disconnect();
    await pool?.end();
    if (admin) {
      await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      await admin.end();
    }
  }, 15_000);

  it('atomically dispatches one persisted request across competing gateways and reuses the result', async () => {
    const broker = new DeviceRpcBroker(prisma);
    const rpc = { getOnlineHosts: () => [workspaceSnapshot.hostId], sendToHost: jest.fn().mockResolvedValue({ kind: 'notebook', parts: [{ type: 'text', text: 'cell' }] }) };
    const first = new DeviceRpcDispatcher(prisma, rpc as never);
    const second = new DeviceRpcDispatcher(prisma, rpc as never);
    const context = { runId: 'r', userId: 'u', toolCallId: 'call' };
    const request = broker.request('NotebookRead', { path: 'note.ipynb' }, context);
    const deadline = Date.now() + 5000;
    while (!(await prisma.outboxEvent.findFirst({ where: { topic: 'device.rpc' } }))) {
      if (Date.now() > deadline) throw new Error('Device request was not persisted.');
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    expect(await prisma.outboxEvent.findFirstOrThrow({ where: { topic: 'device.rpc' }, select: { traceparent: true } })).toEqual({ traceparent: null });
    await Promise.all([first.poll(), second.poll()]);
    expect(await request).toMatchObject({ kind: 'notebook' });
    expect(rpc.sendToHost).toHaveBeenCalledTimes(1);
    expect(rpc.sendToHost).toHaveBeenCalledWith(workspaceSnapshot.hostId, 'NotebookRead', {
      path: 'note.ipynb', sessionId: 's', workspaceSnapshot,
    });
    expect(await broker.request('NotebookRead', { path: 'note.ipynb' }, context)).toMatchObject({ kind: 'notebook' });
    expect(rpc.sendToHost).toHaveBeenCalledTimes(1);
  }, 15_000);
});
