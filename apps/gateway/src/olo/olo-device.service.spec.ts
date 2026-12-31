import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { oloAgentTurnSchema } from '@ocean/contracts';
import {
  OLO_DEVICE_DEREGISTERED_ACTION,
  OLO_DEVICE_REGISTERED_ACTION,
  OLO_DEVICE_REJECTED_ACTION,
  OLO_DEVICE_REVOKED_ACTION,
  OLO_DEVICE_ROTATED_ACTION,
  OloDeviceService,
} from './olo-device.service';

/** In-memory Prisma double with real lookup/update semantics for the
 * device table, so the register -> turn -> revoke path runs end to end
 * through the service instead of asserting mock calls. */
function createHarness() {
  type Row = Record<string, any>;
  const rows: Row[] = [];
  const auditRows: Row[] = [];
  let seq = 0;
  const withUser = (row: Row) => ({
    ...row,
    user: { id: row.userId, workId: `work-${row.userId}` },
  });
  const matches = (row: Row, where: Row) =>
    Object.entries(where).every(([key, value]) => {
      if (value && typeof value === 'object' && 'not' in value) return row[key] !== value.not;
      return row[key] === value;
    });
  const oloDevice = {
    findUnique: jest.fn(async ({ where }: any) => {
      const row = rows.find((candidate) => matches(candidate, where));
      return row ? withUser(row) : null;
    }),
    findUniqueOrThrow: jest.fn(async ({ where }: any) => {
      const row = rows.find((candidate) => matches(candidate, where));
      if (!row) throw new Error('not found');
      return { ...row };
    }),
    findFirst: jest.fn(async ({ where }: any) => {
      const row = rows.find((candidate) => matches(candidate, where));
      return row ? { ...row } : null;
    }),
    findMany: jest.fn(async ({ where }: any) =>
      rows.filter((row) => matches(row, where)).map((row) => ({ ...row }))),
    create: jest.fn(async ({ data }: any) => {
      seq += 1;
      const row = {
        id: `device-${seq}`,
        credentialVersion: 1,
        status: 'active',
        revokedAt: null,
        deregisteredAt: null,
        lastSeenAt: null,
        createdAt: new Date(1000 * seq),
        updatedAt: new Date(1000 * seq),
        ...data,
      };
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
  };
  const space = { findUnique: jest.fn(async ({ where }: any) => ({ id: where.id })) };
  // Distinct transaction client: audit writes inside a device mutation
  // must receive this exact client, not the root Prisma client.
  const tx: any = { oloDevice, space };
  const prisma: any = {
    oloDevice,
    space,
    $transaction: jest.fn(async (callback: any) => callback(tx)),
  };
  const auditClients: unknown[] = [];
  const audit = {
    record: jest.fn(async (data: any, client?: unknown) => {
      auditRows.push(data);
      auditClients.push(client);
      return { id: `audit-${auditRows.length}` };
    }),
  };
  const spaces = {
    ensureLifeSpace: jest.fn(async (userId: string) => ({ id: `life-${userId}`, type: 'life' })),
  };
  const service = new OloDeviceService(prisma, spaces as never, audit as never);
  return { service, rows, auditRows, audit, auditClients, tx };
}

const registration = { subjectId: 'person_1', bodyId: 'iphone_1', name: 'Phone', platform: 'ios' };
const voiceTurn = oloAgentTurnSchema.parse({
  subjectId: 'person_1', sourceBodyId: 'iphone_1', sessionId: 'session_1',
  turnId: '00000000-0000-4000-8000-000000000001', transcript: 'hello',
});
const intentTurn = oloAgentTurnSchema.parse({
  kind: 'intent', subjectId: 'person_1', sourceBodyId: 'iphone_1', sessionId: 'session_1',
  turnId: '00000000-0000-4000-8000-000000000002',
  intent: { id: 'task_1', subjectId: 'person_1', rawIntent: 'remind me at nine' },
});

describe('OloDeviceService registration lifecycle', () => {
  it('registers, returns the credential once and stores only its hash', async () => {
    const { service, rows, auditRows, auditClients, tx } = createHarness();
    const issued = await service.register('user-1', registration);

    expect(issued.credential).toMatch(/^ocean_olo_[0-9a-f]{64}$/);
    expect(issued.device).toMatchObject({
      subjectId: 'person_1', bodyId: 'iphone_1', status: 'active', credentialVersion: 1,
    });
    expect(rows).toHaveLength(1);
    expect(rows[0].credentialHash).toBe(
      createHash('sha256').update(issued.credential).digest('hex'),
    );
    expect(JSON.stringify(rows[0])).not.toContain(issued.credential);
    expect(await service.list('user-1')).toEqual([issued.device]);
    expect(auditRows.map((row) => row.action)).toEqual([OLO_DEVICE_REGISTERED_ACTION]);
    expect(auditRows[0]).toMatchObject({ actorUserId: 'user-1', spaceId: 'life-user-1' });
    expect(auditClients).toEqual([tx]);
  });

  it('rejects duplicate registration and cross-user takeover', async () => {
    const { service } = createHarness();
    await service.register('user-1', registration);
    await expect(service.register('user-1', registration)).rejects.toBeInstanceOf(ConflictException);
    await expect(service.register('user-2', registration)).rejects.toBeInstanceOf(ConflictException);
    await expect(service.register('user-1', { ...registration, subjectId: 'person_2' }))
      .rejects.toBeInstanceOf(ConflictException);
    expect(await service.list('user-2')).toEqual([]);
  });

  it('harness: register -> credential turn -> rotate -> revoke -> rejected', async () => {
    const { service, auditRows, auditClients, tx } = createHarness();
    const issued = await service.register('user-1', registration);

    const device = await service.authenticate(issued.credential);
    expect(device).toMatchObject({ userId: 'user-1', subjectId: 'person_1', bodyId: 'iphone_1' });
    const requestUser = { dbId: 'user-1', authType: 'olo-device', oloDevice: device! };
    await expect(service.authorizeTurn(requestUser, voiceTurn))
      .resolves.toEqual({ deviceId: issued.device.id, spaceId: 'life-user-1' });
    await expect(service.authorizeTurn(requestUser, intentTurn))
      .resolves.toEqual({ deviceId: issued.device.id, spaceId: 'life-user-1' });

    const rotated = await service.rotate('user-1', issued.device.id);
    expect(rotated.credential).not.toBe(issued.credential);
    expect(rotated.device.credentialVersion).toBe(2);
    expect(await service.authenticate(issued.credential)).toBeNull();
    expect(await service.authenticate(rotated.credential)).toMatchObject({ userId: 'user-1' });

    const revoked = await service.revoke('user-1', issued.device.id, { reason: 'lost' });
    expect(revoked.status).toBe('revoked');
    expect(await service.authenticate(rotated.credential)).toBeNull();
    await expect(service.rotate('user-1', issued.device.id)).rejects.toBeInstanceOf(ConflictException);

    expect(auditRows.map((row) => row.action)).toEqual([
      OLO_DEVICE_REGISTERED_ACTION,
      OLO_DEVICE_ROTATED_ACTION,
      OLO_DEVICE_REVOKED_ACTION,
      OLO_DEVICE_REJECTED_ACTION,
    ]);
    expect(auditRows.at(-1)?.inputJson).toMatchObject({ reason: 'revoked', bodyId: 'iphone_1' });
    // Register/rotate/revoke audit inside their transaction; the
    // post-revoke rejection audit is not transactional.
    expect(auditClients).toEqual([tx, tx, tx, undefined]);
  });

  it('deregisters, hides from list, rejects calls and allows re-registration', async () => {
    const { service, auditRows } = createHarness();
    const issued = await service.register('user-1', registration);
    const deregistered = await service.deregister('user-1', issued.device.id);
    expect(deregistered.status).toBe('deregistered');
    expect(await service.list('user-1')).toEqual([]);
    expect(await service.authenticate(issued.credential)).toBeNull();
    expect(auditRows.map((row) => row.action)).toContain(OLO_DEVICE_DEREGISTERED_ACTION);
    expect(auditRows.at(-1)?.inputJson).toMatchObject({ reason: 'deregistered' });

    const reissued = await service.register('user-1', registration);
    expect(reissued.device.id).toBe(issued.device.id);
    expect(reissued.device.status).toBe('active');
    expect(reissued.credential).not.toBe(issued.credential);
    expect(await service.authenticate(reissued.credential)).toMatchObject({ userId: 'user-1' });
  });

  it('isolates devices per user for rotate, revoke and deregister', async () => {
    const { service } = createHarness();
    const issued = await service.register('user-1', registration);
    await expect(service.rotate('user-2', issued.device.id)).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.revoke('user-2', issued.device.id, {})).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.deregister('user-2', issued.device.id)).rejects.toBeInstanceOf(NotFoundException);
    expect(await service.authenticate(issued.credential)).toMatchObject({ userId: 'user-1' });
  });

  it('rejects unknown credentials without fabricating an audit row', async () => {
    const { service, auditRows } = createHarness();
    await service.register('user-1', registration);
    const before = auditRows.length;
    expect(await service.authenticate(`ocean_olo_${'b'.repeat(64)}`)).toBeNull();
    expect(await service.authenticate('ocean_sk_fixture')).toBeNull();
    expect(auditRows).toHaveLength(before);
  });

  it('rejects non-device credentials and identity mismatches with audit', async () => {
    const { service, auditRows } = createHarness();
    const issued = await service.register('user-1', registration);
    const device = await service.authenticate(issued.credential);

    await expect(service.authorizeTurn(
      { dbId: 'user-1', authType: 'api-key' }, voiceTurn,
    )).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.authorizeTurn(
      { dbId: 'user-1', authType: 'olo-device', oloDevice: device! },
      { ...voiceTurn, sourceBodyId: 'watch_1' },
    )).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.authorizeTurn(
      { dbId: 'user-2', authType: 'olo-device', oloDevice: device! }, voiceTurn,
    )).rejects.toBeInstanceOf(ForbiddenException);

    const rejections = auditRows.filter((row) => row.action === OLO_DEVICE_REJECTED_ACTION);
    expect(rejections.map((row) => row.inputJson.reason)).toEqual([
      'not_device_credential', 'identity_mismatch', 'not_device_credential',
    ]);
  });
});
