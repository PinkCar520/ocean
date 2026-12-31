import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import {
  OLO_NOTIFICATION_ACTED_ACTION,
  OLO_NOTIFICATION_READ_ACTION,
  OLO_OBSERVATION_INGESTED_ACTION,
  OLO_OBSERVATION_REJECTED_ACTION,
  OLO_PROACTIVE_SUGGESTED_ACTION,
  OloContextService,
} from './olo-context.service';
import { OloDeviceService, type AuthenticatedOloDevice } from './olo-device.service';
import { SpaceService } from '../space/space.service';

/**
 * In-memory Prisma double with real lookup/update semantics for the
 * device, observation and notification tables, so the register ->
 * ingest -> suggest -> notification-center path runs end to end
 * through the services instead of asserting mock calls.
 */
function createHarness() {
  type Row = Record<string, any>;
  const devices: Row[] = [];
  const observations: Row[] = [];
  const notifications: Row[] = [];
  const memories: Row[] = [];
  const auditRows: Row[] = [];
  let seq = 0;

  const matchesValue = (actual: any, expected: any): boolean => {
    if (expected && typeof expected === 'object' && !(expected instanceof Date)) {
      if ('not' in expected) return actual !== expected.not;
      if ('gt' in expected) return actual > expected.gt;
      if ('in' in expected) return expected.in.includes(actual);
      return Object.entries(expected).every(([key, value]) =>
        matchesValue(actual?.[key], value),
      );
    }
    return actual === expected;
  };
  const matches = (row: Row, where: Row = {}): boolean =>
    Object.entries(where).every(([key, value]) => {
      if (key === 'OR') return (value as Row[]).some((item) => matches(row, item));
      if (key.includes('_') && value && typeof value === 'object' && !('not' in value) && !('gt' in value) && !('in' in value)) {
        // Composite unique key, e.g. userId_idempotencyKey.
        return Object.entries(value as Row).every(
          ([field, expected]) => row[field] === expected,
        );
      }
      return matchesValue(row[key], value);
    });
  const project = (row: Row, select?: Row) => {
    if (!select) return { ...row };
    const out: Row = {};
    for (const key of Object.keys(select)) out[key] = row[key];
    return out;
  };
  const table = (rows: Row[], defaults: () => Row) => ({
    findUnique: jest.fn(async ({ where, select, include }: any) => {
      const row = rows.find((candidate) => matches(candidate, where));
      if (!row) return null;
      const out = project(row, select);
      if (include?.user) out.user = { id: row.userId, workId: `work-${row.userId}` };
      return out;
    }),
    findUniqueOrThrow: jest.fn(async ({ where, select }: any) => {
      const row = rows.find((candidate) => matches(candidate, where));
      if (!row) throw new Error('not found');
      return project(row, select);
    }),
    findFirst: jest.fn(async ({ where, select }: any) => {
      const row = rows.find((candidate) => matches(candidate, where));
      return row ? project(row, select) : null;
    }),
    findMany: jest.fn(async ({ where, orderBy, take, select }: any = {}) => {
      let found = rows.filter((row) => matches(row, where));
      for (const spec of [...(Array.isArray(orderBy) ? orderBy : orderBy ? [orderBy] : [])].reverse()) {
        const [field, direction] = Object.entries(spec)[0] as [string, string];
        found = [...found].sort((a, b) => {
          const cmp = a[field] < b[field] ? -1 : a[field] > b[field] ? 1 : 0;
          return direction === 'desc' ? -cmp : cmp;
        });
      }
      if (take !== undefined) found = found.slice(0, take);
      return found.map((row) => project(row, select));
    }),
    count: jest.fn(async ({ where }: any = {}) =>
      rows.filter((row) => matches(row, where)).length,
    ),
    create: jest.fn(async ({ data }: any) => {
      seq += 1;
      const row = { ...defaults(), id: data.id ?? `row-${seq}`, ...data };
      rows.push(row);
      return { ...row };
    }),
    update: jest.fn(async ({ where, data }: any) => {
      const row = rows.find((candidate) => matches(candidate, where));
      if (!row) throw new Error('not found');
      Object.assign(row, data, { updatedAt: new Date() });
      return { ...row };
    }),
    updateMany: jest.fn(async ({ where, data }: any) => {
      let count = 0;
      for (const row of rows) {
        if (matches(row, where)) {
          Object.assign(row, data, { updatedAt: new Date() });
          count += 1;
        }
      }
      return { count };
    }),
  });

  const prisma: any = {
    oloDevice: table(devices, () => ({
      credentialVersion: 1,
      status: 'active',
      revokedAt: null,
      deregisteredAt: null,
      lastSeenAt: null,
      lastObservationSequence: 0,
      createdAt: new Date(1000 * seq),
      updatedAt: new Date(1000 * seq),
    })),
    oloObservation: table(observations, () => ({
      serverReceivedAt: new Date(),
      createdAt: new Date(),
    })),
    oloProactiveNotification: table(notifications, () => ({
      status: 'pending',
      readAt: null,
      actedAt: null,
      dismissedAt: null,
      createdAt: new Date(1000 * seq),
      updatedAt: new Date(1000 * seq),
    })),
    lifeMemory: table(memories, () => ({
      tags: [],
      type: 'note',
      source: 'chat',
      visibility: 'life',
      status: 'active',
      sensitivity: 'personal',
      confidence: 1,
      createdAt: new Date(),
      updatedAt: new Date(),
    })),
    auditLog: table(auditRows, () => ({ createdAt: new Date() })),
    userPreference: { findUnique: jest.fn(async () => null) },
    membership: {
      findUnique: jest.fn(async () => ({ id: 'membership-1', status: 'active' })),
      create: jest.fn(async () => ({})),
    },
    space: { findUnique: jest.fn(async ({ where }: any) => ({ id: where.id, type: 'life' })) },
  };
  // Advisory-lock double: records the lock SQL and serializes on the
  // lock key until the transaction ends, mirroring
  // pg_advisory_xact_lock semantics closely enough to prove ingest
  // holds the lock across its check-then-act section. It cannot
  // prove Postgres itself serializes; that needs a real-Postgres
  // (heavy-tier) run.
  const lockCalls: { sql: string; values: unknown[] }[] = [];
  const lockTails = new Map<string, Promise<void>>();
  prisma.$transaction = jest.fn(async (fn: any) => {
    const releases: (() => void)[] = [];
    const tx = {
      ...prisma,
      $executeRaw: jest.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
        lockCalls.push({ sql: strings.join('?'), values });
        const key = String(values[0]);
        const previous = lockTails.get(key) ?? Promise.resolve();
        let release!: () => void;
        const held = new Promise<void>((resolve) => { release = resolve; });
        lockTails.set(key, previous.then(() => held));
        await previous;
        releases.push(release);
        return 1;
      }),
    };
    try {
      return await fn(tx);
    } finally {
      for (const release of releases) release();
    }
  });

  const audit: any = {
    record: jest.fn(async (data: Row) => {
      auditRows.push({ ...data });
      return { id: `audit-${auditRows.length}` };
    }),
  };
  const spaceService: any = {
    ensureLifeSpace: jest.fn(async (userId: string) => ({
      id: SpaceService.lifeSpaceIdFor(userId),
    })),
  };
  return {
    prisma,
    lockCalls,
    audit,
    auditRows,
    devices,
    observations,
    notifications,
    memories,
    deviceService: new OloDeviceService(prisma, spaceService, audit),
    contextService: new OloContextService(prisma, audit),
  };
}

// Thursday 2026-12-31 09:00 Asia/Shanghai: peak tier.
const PEAK_NOW = new Date('2026-12-31T01:00:00.000Z');
// Saturday 2027-01-02 09:00 Asia/Shanghai: off-peak tier.
const OFF_PEAK_NOW = new Date('2027-01-02T01:00:00.000Z');

function ingestBody(
  overrides: {
    id?: string;
    sequence?: number;
    subjectId?: string;
    bodyId?: string;
    optedIn?: boolean;
    startsAt?: Date;
    eventId?: string;
  } = {},
) {
  const startsAt = overrides.startsAt ?? new Date(PEAK_NOW.getTime() + 30 * 60 * 1000);
  return {
    sequence: overrides.sequence ?? 1,
    observation: {
      id: overrides.id ?? 'obs_1',
      schemaVersion: 1,
      subjectId: overrides.subjectId ?? 'person_1',
      kind: 'calendar.event',
      payload: {
        eventId: overrides.eventId ?? 'flight_1',
        title: '机场出发',
        startsAt: startsAt.toISOString(),
        proactiveOptIn: overrides.optedIn === false ? 'false' : 'true',
      },
      source: {
        provider: 'fixture',
        bodyId: overrides.bodyId ?? 'iphone_1',
        sourceRef: overrides.id ?? 'obs_1',
      },
      observedAt: PEAK_NOW.toISOString(),
      receivedAt: PEAK_NOW.toISOString(),
      validUntil: new Date(startsAt.getTime() + 60 * 60 * 1000).toISOString(),
      confidence: 1,
      sensitivity: 'personal',
      permissionScope: 'calendar.read',
    },
  };
}

async function registeredDevice(
  harness: ReturnType<typeof createHarness>,
  userId = 'user-1',
  subjectId = 'person_1',
  bodyId = 'iphone_1',
): Promise<AuthenticatedOloDevice> {
  const issued = await harness.deviceService.register(userId, { subjectId, bodyId });
  const device = await harness.deviceService.authenticate(issued.credential);
  if (!device) throw new Error('device authentication failed');
  return device;
}

describe('OloContextService ingest', () => {
  it('registers, ingests, suggests and surfaces the notification end to end', async () => {
    const harness = createHarness();
    const device = await registeredDevice(harness);

    const result = await harness.contextService.ingest(
      device, ingestBody(), 'key-1', PEAK_NOW,
    );
    expect(result).toMatchObject({
      observationId: 'obs_1', created: true, sequence: 1,
      lastSequence: 1, gapDetected: false, outOfOrder: false, suggestionCount: 1,
    });

    const list = await harness.contextService.listNotifications('user-1');
    expect(list.unreadCount).toBe(1);
    expect(list.emptyMessage).toBeNull();
    expect(list.items).toHaveLength(1);
    expect(list.items[0]).toMatchObject({
      subjectId: 'person_1', eventKey: 'flight_1',
      kind: 'upcoming_calendar_event', observationId: 'obs_1',
      status: 'pending', statusLabel: '待处理',
    });
    expect(list.items[0].message).toContain('机场出发');

    // Peak tier: rule evaluation only, zero model cost, auditable.
    expect(harness.notifications[0]).toMatchObject({
      priceTier: 'peak', evaluationMode: 'rules', modelCostUsd: 0,
    });
    const actions = harness.auditRows.map((row) => row.action);
    expect(actions).toContain(OLO_OBSERVATION_INGESTED_ACTION);
    expect(actions).toContain(OLO_PROACTIVE_SUGGESTED_ACTION);
    const suggested = harness.auditRows.find(
      (row) => row.action === OLO_PROACTIVE_SUGGESTED_ACTION,
    );
    expect(suggested?.inputJson).toMatchObject({
      eventKey: 'flight_1', priceTier: 'peak',
      evaluationMode: 'rules', modelCostUsd: 0,
    });

    const read = await harness.contextService.updateNotificationStatus(
      'user-1', list.items[0].id, { status: 'read' }, PEAK_NOW,
    );
    expect(read).toMatchObject({ status: 'read', statusLabel: '已读' });
    expect(read.readAt).toBe(PEAK_NOW.toISOString());
    const acted = await harness.contextService.updateNotificationStatus(
      'user-1', list.items[0].id, { status: 'acted' }, PEAK_NOW,
    );
    expect(acted).toMatchObject({ status: 'acted', statusLabel: '已行动' });
    const after = await harness.contextService.listNotifications('user-1');
    expect(after.unreadCount).toBe(0);
    expect(harness.auditRows.map((row) => row.action)).toContain(
      OLO_NOTIFICATION_READ_ACTION,
    );
    expect(harness.auditRows.map((row) => row.action)).toContain(
      OLO_NOTIFICATION_ACTED_ACTION,
    );
  });

  it('is idempotent on replay and conflicts on key or id reuse', async () => {
    const harness = createHarness();
    const device = await registeredDevice(harness);
    await harness.contextService.ingest(device, ingestBody(), 'key-1', PEAK_NOW);

    const replay = await harness.contextService.ingest(
      device, ingestBody(), 'key-1', PEAK_NOW,
    );
    expect(replay).toMatchObject({ created: false, suggestionCount: 0 });
    expect(harness.observations).toHaveLength(1);
    expect(harness.notifications).toHaveLength(1);

    await expect(
      harness.contextService.ingest(
        device, ingestBody({ id: 'obs_2', sequence: 2 }), 'key-1', PEAK_NOW,
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(
      harness.contextService.ingest(
        device, ingestBody({ sequence: 2 }), 'key-2', PEAK_NOW,
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(
      harness.contextService.ingest(device, ingestBody(), undefined, PEAK_NOW),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      harness.contextService.ingest(device, { sequence: 0 }, 'key-3', PEAK_NOW),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('reports sequence gaps and late arrivals without blocking the outbox', async () => {
    const harness = createHarness();
    const device = await registeredDevice(harness);
    const first = await harness.contextService.ingest(
      device, ingestBody({ sequence: 3, optedIn: false }), 'key-3', PEAK_NOW,
    );
    expect(first).toMatchObject({ gapDetected: true, outOfOrder: false, lastSequence: 3 });
    const late = await harness.contextService.ingest(
      device,
      ingestBody({ id: 'obs_2', sequence: 2, optedIn: false }),
      'key-2', PEAK_NOW,
    );
    expect(late).toMatchObject({ created: true, gapDetected: false, outOfOrder: true, lastSequence: 3 });
    await expect(
      harness.contextService.ingest(
        device,
        ingestBody({ id: 'obs_9', sequence: 3, optedIn: false }),
        'key-9', PEAK_NOW,
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(harness.observations).toHaveLength(2);
  });

  it('rejects identity mismatch and audits the rejection', async () => {
    const harness = createHarness();
    const device = await registeredDevice(harness);
    await expect(
      harness.contextService.ingest(
        device, ingestBody({ subjectId: 'person_2' }), 'key-1', PEAK_NOW,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      harness.contextService.ingest(
        device, ingestBody({ bodyId: 'iphone_2' }), 'key-2', PEAK_NOW,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(harness.observations).toHaveLength(0);
    expect(
      harness.auditRows.filter(
        (row) => row.action === OLO_OBSERVATION_REJECTED_ACTION,
      ),
    ).toHaveLength(2);
  });

  it('does not suggest without opt-in, and cooldown survives re-evaluation', async () => {
    const harness = createHarness();
    const device = await registeredDevice(harness);
    const noOptIn = await harness.contextService.ingest(
      device, ingestBody({ optedIn: false }), 'key-1', PEAK_NOW,
    );
    expect(noOptIn.suggestionCount).toBe(0);

    const optedIn = await harness.contextService.ingest(
      device,
      ingestBody({ id: 'obs_2', sequence: 2 }),
      'key-2', PEAK_NOW,
    );
    expect(optedIn.suggestionCount).toBe(1);
    // A later observation for the same event re-evaluates the view but
    // durable cooldown history suppresses a second suggestion.
    const again = await harness.contextService.ingest(
      device,
      ingestBody({ id: 'obs_3', sequence: 3 }),
      'key-3', new Date(PEAK_NOW.getTime() + 5 * 60 * 1000),
    );
    expect(again.suggestionCount).toBe(0);
    expect(harness.notifications).toHaveLength(1);
  });

  it('serializes concurrent ingest per device so cooldown and watermark hold', async () => {
    const harness = createHarness();
    const device = await registeredDevice(harness);
    // Two concurrent ingests for the same event: without the
    // advisory lock both could read empty cooldown history and
    // suggest twice. The double serializes on the lock key (real
    // Postgres serialization is heavy-tier evidence, not this).
    const [first, second] = await Promise.all([
      harness.contextService.ingest(device, ingestBody(), 'key-1', PEAK_NOW),
      harness.contextService.ingest(
        device, ingestBody({ id: 'obs_2', sequence: 2 }), 'key-2', PEAK_NOW,
      ),
    ]);
    expect(first.created).toBe(true);
    expect(second.created).toBe(true);
    expect(first.suggestionCount + second.suggestionCount).toBe(1);
    expect(harness.notifications).toHaveLength(1);
    expect(Math.max(first.lastSequence, second.lastSequence)).toBe(2);
    expect(harness.devices[0].lastObservationSequence).toBe(2);
    // The lock SQL is issued once per ingest, keyed by device.
    expect(harness.lockCalls).toHaveLength(2);
    for (const call of harness.lockCalls) {
      expect(call.sql).toContain('pg_advisory_xact_lock(hashtext(');
      expect(call.values).toEqual([`olo-observation-ingest:${device.deviceId}`]);
    }
  });

  it('rejects naive or non-ISO timestamps, oversized sequence and payload', async () => {
    const harness = createHarness();
    const device = await registeredDevice(harness);
    const naive = ingestBody();
    naive.observation.observedAt = '2026-12-31T09:00:00';
    await expect(
      harness.contextService.ingest(device, naive, 'key-naive', PEAK_NOW),
    ).rejects.toBeInstanceOf(BadRequestException);
    const nonIso = ingestBody();
    nonIso.observation.receivedAt = 'Dec 31, 2026';
    await expect(
      harness.contextService.ingest(device, nonIso, 'key-noniso', PEAK_NOW),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      harness.contextService.ingest(
        device, ingestBody({ sequence: 2147483648 }), 'key-seq', PEAK_NOW,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    const longTitle = ingestBody();
    longTitle.observation.payload.title = 'x'.repeat(501);
    await expect(
      harness.contextService.ingest(device, longTitle, 'key-title', PEAK_NOW),
    ).rejects.toBeInstanceOf(BadRequestException);
    const longValue = ingestBody();
    (longValue.observation.payload as Record<string, string>).note =
      'x'.repeat(2001);
    await expect(
      harness.contextService.ingest(device, longValue, 'key-value', PEAK_NOW),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(harness.observations).toHaveLength(0);
  });

  it('records the off-peak tier outside peak windows', async () => {
    const harness = createHarness();
    const device = await registeredDevice(harness);
    const result = await harness.contextService.ingest(
      device,
      ingestBody({ startsAt: new Date(OFF_PEAK_NOW.getTime() + 30 * 60 * 1000) }),
      'key-1', OFF_PEAK_NOW,
    );
    expect(result.created).toBe(true);
    expect(result.suggestionCount).toBe(1);
    expect(harness.notifications[0]).toMatchObject({
      priceTier: 'offPeak', evaluationMode: 'rules', modelCostUsd: 0,
    });
  });
});

describe('OloContextService notification center', () => {
  it('isolates users and enforces terminal states', async () => {
    const harness = createHarness();
    const device = await registeredDevice(harness);
    await harness.contextService.ingest(device, ingestBody(), 'key-1', PEAK_NOW);
    const [item] = (await harness.contextService.listNotifications('user-1')).items;

    const otherList = await harness.contextService.listNotifications('user-2');
    expect(otherList.items).toEqual([]);
    expect(otherList.emptyMessage).toBe('暂无主动建议');
    await expect(
      harness.contextService.updateNotificationStatus(
        'user-2', item.id, { status: 'read' }, PEAK_NOW,
      ),
    ).rejects.toBeInstanceOf(NotFoundException);

    const dismissed = await harness.contextService.updateNotificationStatus(
      'user-1', item.id, { status: 'dismissed' }, PEAK_NOW,
    );
    expect(dismissed).toMatchObject({ status: 'dismissed', statusLabel: '已忽略' });
    // Same-status replay is idempotent; leaving a terminal state is not.
    await expect(
      harness.contextService.updateNotificationStatus(
        'user-1', item.id, { status: 'dismissed' }, PEAK_NOW,
      ),
    ).resolves.toMatchObject({ status: 'dismissed' });
    await expect(
      harness.contextService.updateNotificationStatus(
        'user-1', item.id, { status: 'read' }, PEAK_NOW,
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(
      harness.contextService.updateNotificationStatus(
        'user-1', item.id, { status: 'pending' }, PEAK_NOW,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      harness.contextService.listNotifications('user-1', { status: 'bogus' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    const filtered = await harness.contextService.listNotifications('user-1', {
      status: 'dismissed',
    });
    expect(filtered.items).toHaveLength(1);
  });

  it('clamps a zero or negative limit to one instead of the default page', async () => {
    const harness = createHarness();
    const device = await registeredDevice(harness);
    await harness.contextService.ingest(device, ingestBody(), 'key-1', PEAK_NOW);
    await harness.contextService.ingest(
      device,
      ingestBody({ id: 'obs_2', sequence: 2, eventId: 'flight_2' }),
      'key-2', PEAK_NOW,
    );
    expect(
      (await harness.contextService.listNotifications('user-1', { limit: 0 })).items,
    ).toHaveLength(1);
    expect(
      (await harness.contextService.listNotifications('user-1', { limit: -5 })).items,
    ).toHaveLength(1);
    expect(
      (await harness.contextService.listNotifications('user-1', { limit: Number.NaN })).items,
    ).toHaveLength(2);
  });

  it('keeps another user from claiming the same observation id', async () => {
    const harness = createHarness();
    const device = await registeredDevice(harness);
    await harness.contextService.ingest(device, ingestBody(), 'key-1', PEAK_NOW);
    const other = await registeredDevice(harness, 'user-2', 'person_2', 'iphone_2');
    await expect(
      harness.contextService.ingest(
        other,
        ingestBody({ subjectId: 'person_2', bodyId: 'iphone_2' }),
        'key-1', PEAK_NOW,
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(harness.observations).toHaveLength(1);
  });
});

describe('OloContextService unified memory (docs/specs/memory.md)', () => {
  function candidateBody(overrides: Record<string, any> = {}) {
    return {
      sequence: overrides.sequence ?? 1,
      observation: {
        id: overrides.id ?? 'obs_mem_1',
        schemaVersion: 1,
        subjectId: 'person_1',
        kind: 'memory.candidate',
        payload: {
          content: overrides.content ?? '用户通常早上七点起床',
          ...(overrides.payload ?? {}),
        },
        source: { provider: 'fixture', bodyId: 'iphone_1', sourceRef: overrides.id ?? 'obs_mem_1' },
        observedAt: PEAK_NOW.toISOString(),
        receivedAt: PEAK_NOW.toISOString(),
        confidence: overrides.confidence ?? 0.95,
        sensitivity: overrides.sensitivity ?? 'personal',
        permissionScope: 'memory.write',
      },
    };
  }

  it('adjudicates a device candidate into unified memory and replays idempotently', async () => {
    const harness = createHarness();
    const device = await registeredDevice(harness);
    const result = await harness.contextService.ingest(
      device, candidateBody(), 'mem-key-1', PEAK_NOW,
    );
    expect(result.memoryDecision).toBe('store');
    expect(result.memoryId).toBeTruthy();
    expect(harness.memories).toHaveLength(1);
    expect(harness.memories[0]).toMatchObject({
      content: '用户通常早上七点起床',
      source: 'olo',
      visibility: 'life',
      status: 'active',
      sourceRef: 'obs_mem_1',
    });
    // Replay returns the same outcome without a second row.
    const replay = await harness.contextService.ingest(
      device, candidateBody(), 'mem-key-1', PEAK_NOW,
    );
    expect(replay.created).toBe(false);
    expect(replay.memoryDecision).toBe('store');
    expect(replay.memoryId).toBe(result.memoryId);
    expect(harness.memories).toHaveLength(1);
    // Snapshot is the read-only cache source: active life rows only.
    const snapshot = await harness.contextService.memorySnapshot(device, PEAK_NOW);
    expect(snapshot.items).toHaveLength(1);
    expect(snapshot.items[0]).toMatchObject({
      content: '用户通常早上七点起床', source: 'olo', visibility: 'life',
    });
    expect(snapshot.pendingCount).toBe(0);
  });

  it('restricted candidates are rejected and store nothing; low confidence pends', async () => {
    const harness = createHarness();
    const device = await registeredDevice(harness);
    const rejected = await harness.contextService.ingest(
      device,
      candidateBody({ id: 'obs_mem_r', sensitivity: 'restricted', content: '受限事实' }),
      'mem-key-r', PEAK_NOW,
    );
    expect(rejected.memoryDecision).toBe('reject');
    expect(rejected.memoryId).toBeUndefined();
    expect(harness.memories).toHaveLength(0);

    const asked = await harness.contextService.ingest(
      device,
      candidateBody({ id: 'obs_mem_a', sequence: 2, confidence: 0.5, content: '低置信事实' }),
      'mem-key-a', PEAK_NOW,
    );
    expect(asked.memoryDecision).toBe('ask');
    expect(harness.memories).toHaveLength(1);
    expect(harness.memories[0].status).toBe('pending');
    const snapshot = await harness.contextService.memorySnapshot(device, PEAK_NOW);
    expect(snapshot.items).toHaveLength(0);
    expect(snapshot.pendingCount).toBe(1);
    // The rejected candidate body never lands in the observation
    // table (and so never in the context view).
    const stored = harness.observations.find((row) => row.id === 'obs_mem_r');
    expect(JSON.stringify(stored?.payload)).not.toContain('受限事实');
    expect(stored?.payload).toMatchObject({ memoryDecision: 'reject' });
  });

  it('paused memory rejects candidates without pending and ships an empty snapshot', async () => {
    const harness = createHarness();
    const device = await registeredDevice(harness);
    const stored = await harness.contextService.ingest(
      device, candidateBody(), 'mem-key-1', PEAK_NOW,
    );
    expect(stored.memoryDecision).toBe('store');
    harness.prisma.userPreference.findUnique.mockResolvedValue({
      memoryEnabled: false,
      memorySensitiveTopicsEnabled: false,
    });
    const paused = await harness.contextService.ingest(
      device,
      candidateBody({ id: 'obs_mem_p', sequence: 2, content: '暂停期间的事实' }),
      'mem-key-p', PEAK_NOW,
    );
    expect(paused.memoryDecision).toBe('reject');
    expect(paused.memoryId).toBeUndefined();
    // No pending row was left behind; only the pre-pause memory.
    expect(harness.memories).toHaveLength(1);
    expect(harness.memories[0].status).toBe('active');
    const snapshot = await harness.contextService.memorySnapshot(device, PEAK_NOW);
    expect(snapshot.items).toEqual([]);
    expect(snapshot.pendingCount).toBe(0);
  });

  it('full store returns reject without failing the ingest', async () => {
    const harness = createHarness();
    const device = await registeredDevice(harness);
    for (let i = 0; i < 200; i++) {
      harness.memories.push({
        id: `seed-${i}`, content: `seed ${i}`, tags: [], type: 'note',
        source: 'chat', visibility: 'life', status: 'active',
        sensitivity: 'personal', confidence: 1,
        spaceId: 'life-user-1', createdAt: new Date(), updatedAt: new Date(),
      });
    }
    const result = await harness.contextService.ingest(
      device, candidateBody({ content: '装不下的事实' }), 'mem-key-full', PEAK_NOW,
    );
    expect(result.created).toBe(true);
    expect(result.memoryDecision).toBe('reject');
    expect(harness.memories).toHaveLength(200);
    expect(harness.observations).toHaveLength(1);
  });

  it('deduplicated candidate replay resolves the twin; ask on active reports store', async () => {
    const harness = createHarness();
    const device = await registeredDevice(harness);
    const first = await harness.contextService.ingest(
      device, candidateBody(), 'mem-key-1', PEAK_NOW,
    );
    const secondBody = candidateBody({ id: 'obs_mem_2', sequence: 2 });
    const second = await harness.contextService.ingest(
      device, secondBody, 'mem-key-2', PEAK_NOW,
    );
    expect(second.memoryDecision).toBe('store');
    expect(second.memoryId).toBe(first.memoryId);
    expect(harness.memories).toHaveLength(1);
    const replay = await harness.contextService.ingest(
      device, secondBody, 'mem-key-2', PEAK_NOW,
    );
    expect(replay.created).toBe(false);
    expect(replay.memoryDecision).toBe('store');
    expect(replay.memoryId).toBe(first.memoryId);
    // A sensitive re-submission of an already-active fact reports
    // store pointing at the active row, never ask pointing at it.
    const sensitive = await harness.contextService.ingest(
      device,
      candidateBody({
        id: 'obs_mem_3', sequence: 3,
        payload: { sensitiveTopic: 'true', explicitUserRequest: 'true' },
      }),
      'mem-key-3', PEAK_NOW,
    );
    expect(sensitive.memoryDecision).toBe('store');
    expect(sensitive.memoryId).toBe(first.memoryId);
  });

  it('replay reports the archived verdict, not current memory state', async () => {
    const harness = createHarness();
    const device = await registeredDevice(harness);
    const askedBody = candidateBody({
      id: 'obs_mem_ask', confidence: 0.5, content: '待确认事实',
    });
    const asked = await harness.contextService.ingest(
      device, askedBody, 'mem-key-ask', PEAK_NOW,
    );
    expect(asked.memoryDecision).toBe('ask');
    // Owner approves afterwards; replay still reports the original
    // ask verdict archived on the observation row.
    harness.memories[0].status = 'active';
    const replayAsk = await harness.contextService.ingest(
      device, askedBody, 'mem-key-ask', PEAK_NOW,
    );
    expect(replayAsk.created).toBe(false);
    expect(replayAsk.memoryDecision).toBe('ask');
    expect(replayAsk.memoryId).toBe(asked.memoryId);
    // Stored then deleted: replay still reports store + the id.
    const storedBody = candidateBody({
      id: 'obs_mem_store', sequence: 2, content: '后来被删的事实',
    });
    const stored = await harness.contextService.ingest(
      device, storedBody, 'mem-key-store', PEAK_NOW,
    );
    expect(stored.memoryDecision).toBe('store');
    harness.memories.splice(
      harness.memories.findIndex((row) => row.id === stored.memoryId), 1,
    );
    const replayStore = await harness.contextService.ingest(
      device, storedBody, 'mem-key-store', PEAK_NOW,
    );
    expect(replayStore.memoryDecision).toBe('store');
    expect(replayStore.memoryId).toBe(stored.memoryId);
  });

  it('device explicitness claims are not trusted for sensitive candidates', async () => {
    const harness = createHarness();
    const device = await registeredDevice(harness);
    const result = await harness.contextService.ingest(
      device,
      candidateBody({
        content: '敏感的个人事实',
        payload: { sensitiveTopic: 'true', explicitUserRequest: 'true' },
      }),
      'mem-key-s', PEAK_NOW,
    );
    expect(result.memoryDecision).toBe('ask');
    expect(harness.memories[0].status).toBe('pending');
  });
});
