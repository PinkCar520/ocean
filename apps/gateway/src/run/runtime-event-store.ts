import { Prisma } from '@prisma/client';
import { isDeepStrictEqual } from 'node:util';
import { replayRuntime, type RuntimeEvent, type RuntimeEventStore } from '@ocean/core';

/** PostgreSQL adapter for the same event protocol used by the CLI local host.
 * Dedicated rows avoid interfering with Gateway's legacy RunEvent sequence.
 */
export class PrismaRuntimeEventStore implements RuntimeEventStore {
  constructor(private readonly prisma: Pick<Prisma.TransactionClient, 'runtimeCoreEvent'>) {}

  async read(runId: string): Promise<readonly RuntimeEvent[]> {
    const rows = await this.prisma.runtimeCoreEvent.findMany({
      where: { runId },
      orderBy: { sequence: 'asc' },
      select: { sequence: true, payload: true },
    });
    if (!rows.length) return [];
    for (let i = 0; i < rows.length; i++) {
      if (rows[i].sequence !== i + 1) throw new Error('Runtime event sequence gap');
    }
    const events = rows.map(row => decodeRuntimeEvent(row.payload));
    replayRuntime(runId, events);
    return events;
  }

  async append(runId: string, expectedRevision: number, events: readonly RuntimeEvent[]): Promise<number> {
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0)
      throw new Error('Invalid runtime expected revision');
    const existing = await this.read(runId);
    if (existing.length !== expectedRevision) throw new Error('Runtime revision conflict');
    if (!events.length) return existing.length;
    const next = [...existing, ...events];
    replayRuntime(runId, next);
    // A unique (runId, sequence) index is the cross-process CAS fence.
    // Competing writers cannot both commit the same expected revision.
    await this.prisma.runtimeCoreEvent.createMany({
      data: events.map((event, index) => ({
        runId,
        sequence: expectedRevision + index + 1,
        payload: encodeRuntimeEvent(event),
      })),
    });
    return next.length;
  }
}


/** JSONB treats object order as insignificant. Core verifies the digest of
 * the exact JSON input saved at preparation, so carry those bytes across
 * the database boundary without changing the shared event or its digest. */
function encodeRuntimeEvent(event: RuntimeEvent): Prisma.InputJsonValue {
  if (event.type === 'tool.prepared' && hasOrderSensitiveObject(event.invocation.input)) {
    return { ...event, preparedInputJson: JSON.stringify(event.invocation.input) } as unknown as Prisma.InputJsonValue;
  }
  return event as unknown as Prisma.InputJsonValue;
}

function hasOrderSensitiveObject(input: unknown): boolean {
  if (Array.isArray(input)) return input.some(hasOrderSensitiveObject);
  if (!input || typeof input !== 'object') return false;
  const values = Object.values(input);
  return values.length > 1 || values.some(hasOrderSensitiveObject);
}

function decodeRuntimeEvent(payload: Prisma.JsonValue): RuntimeEvent {
  const event = payload as unknown as RuntimeEvent;
  if (!payload || typeof payload !== 'object' || !Object.hasOwn(payload, 'preparedInputJson')) return event;
  const { preparedInputJson, ...stored } = payload as Prisma.JsonObject;
  if (event.type !== 'tool.prepared' || !event.invocation || typeof preparedInputJson !== 'string')
    throw new Error('Invalid persisted tool input encoding');
  const input: unknown = JSON.parse(preparedInputJson);
  if (!isDeepStrictEqual(input, event.invocation.input)) throw new Error('Persisted tool input does not match its JSON encoding');
  return { ...stored, invocation: { ...event.invocation, input } } as unknown as RuntimeEvent;
}
