import { PrismaRuntimeEventStore } from './runtime-event-store';
import type { PrismaClient } from '@prisma/client';

describe('Gateway portable runtime event persistence', () => {
 it('rejects malformed historical JSON rather than replaying an invalid rejection discriminator', async () => {
  const at = '2026-01-01T00:00:00Z';
  const rows = [
   { sequence: 1, payload: { type: 'run.created', runId: 'r', at } },
   { sequence: 2, payload: { type: 'tool.rejected', runId: 'r', at, invocationId: 'call', toolName: 'echo', reason: 'unknown' } },
  ];
  const prisma = { runtimeCoreEvent: { findMany: async () => rows } } as unknown as PrismaClient;
  await expect(new PrismaRuntimeEventStore(prisma).read('r')).rejects.toThrow('Invalid tool rejection event');
 });
 it('replays committed events and rejects stale append revisions', async () => {
  const rows: Array<{ sequence: number; payload: unknown }> = [];
  const prisma = {
   runtimeCoreEvent: {
    findMany: async () => [...rows],
    createMany: async ({ data }: any) => {
      for (const row of data) {
        if (rows.some(existing => existing.sequence === row.sequence)) throw new Error('Unique constraint');
        rows.push({ sequence: row.sequence, payload: row.payload });
      }
    },
   },
  } as unknown as PrismaClient;
  const store = new PrismaRuntimeEventStore(prisma);
  const created = { type: 'run.created' as const, runId: 'r', at: '2026-01-01T00:00:00Z' };
  expect(await store.append('r', 0, [created])).toBe(1);
  expect(await store.read('r')).toEqual([created]);
  await expect(store.append('r', 0, [created])).rejects.toThrow('revision conflict');
 });
});
