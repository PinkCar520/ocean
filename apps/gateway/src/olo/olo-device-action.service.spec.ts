import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import {
  canTransitionDeviceAction,
  OLO_DEVICE_ACTION_DISPATCHED_ACTION,
  OLO_DEVICE_ACTION_EXPIRED_ACTION,
  OLO_DEVICE_ACTION_LOCAL_RECEIPT_ACTION,
  OLO_DEVICE_ACTION_RECEIPT_ACTION,
  OloDeviceActionService,
} from './olo-device-action.service';

type Row = Record<string, any>;

const device = {
  deviceId: 'device-1', userId: 'user-1', workId: 'work-1',
  subjectId: 'person_1', bodyId: 'iphone_1',
};

function lifeRun(overrides: Row = {}): Row {
  return {
    id: 'run_1', userId: 'user-1', spaceId: 'life-user-1',
    spaceType: 'life', status: 'running',
    metadata: {
      productProfile: 'olo',
      lifePermissionProfile: 'conservative',
      oloTurn: { subjectId: 'person_1', sourceBodyId: 'iphone_1' },
    },
    ...overrides,
  };
}

function createHarness() {
  const actions: Row[] = [];
  const auditRows: Row[] = [];
  let run: Row | null = lifeRun();
  let deviceRow: Row | null = {
    id: 'device-1', userId: 'user-1', subjectId: 'person_1',
    bodyId: 'iphone_1', status: 'active',
  };
  const matches = (row: Row, where: Row): boolean =>
    Object.entries(where).every(([key, value]) => {
      if (value && typeof value === 'object' && !(value instanceof Date)) {
        if ('lt' in value) return row[key] < value.lt;
        return false;
      }
      return row[key] === value;
    });
  const sortRows = (rows: Row[]) => rows.sort((a, b) =>
    a.createdAt - b.createdAt || String(a.id).localeCompare(String(b.id)));
  const oloDeviceAction = {
    findUnique: jest.fn(async ({ where }: any) => {
      const row = actions.find(candidate => matches(candidate, where));
      return row ? { ...row } : null;
    }),
    findUniqueOrThrow: jest.fn(async ({ where }: any) => {
      const row = actions.find(candidate => matches(candidate, where));
      if (!row) throw new Error('not found');
      return { ...row };
    }),
    findFirst: jest.fn(async ({ where }: any) => {
      const row = actions.find(candidate => matches(candidate, where));
      return row ? { ...row } : null;
    }),
    findMany: jest.fn(async ({ where, take }: any) =>
      sortRows(actions.filter(row => matches(row, where)))
        .slice(0, take ?? undefined).map(row => ({ ...row }))),
    create: jest.fn(async ({ data }: any) => {
      const now = new Date();
      const row: Row = {
        runId: null, toolCallId: null, providerRef: null, evidence: {},
        summary: '', localConfirmation: null, expiresAt: null,
        verifiedAt: null, createdAt: now, updatedAt: now, ...data,
      };
      actions.push(row);
      return { ...row };
    }),
    updateMany: jest.fn(async ({ where, data }: any) => {
      let count = 0;
      for (const row of actions) {
        if (matches(row, where)) {
          Object.assign(row, data, { updatedAt: new Date() });
          count += 1;
        }
      }
      return { count };
    }),
  };
  const tx: any = { oloDeviceAction };
  const prisma: any = {
    oloDeviceAction,
    agentRun: { findUnique: jest.fn(async () => run) },
    oloDevice: { findUnique: jest.fn(async () => deviceRow) },
    $transaction: jest.fn(async (callback: any) => callback(tx)),
  };
  const audit = {
    record: jest.fn(async (data: any) => {
      auditRows.push(data);
      return { id: `audit-${auditRows.length}` };
    }),
  };
  const service = new OloDeviceActionService(prisma, audit as never);
  return {
    service, actions, auditRows,
    setRun: (value: Row | null) => { run = value; },
    setDevice: (value: Row | null) => { deviceRow = value; },
  };
}

const dispatchInput = {
  runId: 'run_1', userId: 'user-1', toolCallId: 'tc_1',
  toolName: 'device_reminder_create',
  capability: 'apple.reminders.create.v1',
  arguments: { title: '买牛奶', dueDate: '2027-01-01T01:00:00.000Z' },
};

describe('OloDeviceActionService dispatch', () => {
  it('persists a prepared server action and audits it against the Run', async () => {
    const { service, auditRows } = createHarness();
    const action = await service.dispatch(dispatchInput);
    expect(action).toMatchObject({
      origin: 'server', status: 'prepared', runId: 'run_1',
      toolCallId: 'tc_1', toolName: 'device_reminder_create',
    });
    expect(action.id).toMatch(/^act_[0-9a-f]{64}$/);
    expect(action.expiresAt).toBeTruthy();
    expect(auditRows).toEqual([expect.objectContaining({
      action: OLO_DEVICE_ACTION_DISPATCHED_ACTION,
      runId: 'run_1', authorization: 'permission-chain',
    })]);
  });

  it('is idempotent for the same call and conflicts on a changed payload', async () => {
    const { service, actions, auditRows } = createHarness();
    const first = await service.dispatch(dispatchInput);
    const again = await service.dispatch(dispatchInput);
    expect(again.id).toBe(first.id);
    expect(actions).toHaveLength(1);
    expect(auditRows).toHaveLength(1);
    await expect(service.dispatch({
      ...dispatchInput, arguments: { title: '别的', dueDate: dispatchInput.arguments.dueDate },
    })).rejects.toBeInstanceOf(ConflictException);
  });

  it('refuses non-life runs, forged profiles and non-running runs', async () => {
    const harness = createHarness();
    harness.setRun(lifeRun({ spaceType: 'work' }));
    await expect(harness.service.dispatch(dispatchInput))
      .rejects.toBeInstanceOf(ForbiddenException);
    harness.setRun(lifeRun({
      metadata: { productProfile: 'olo', oloTurn: { subjectId: 'person_1', sourceBodyId: 'iphone_1' } },
    }));
    await expect(harness.service.dispatch(dispatchInput))
      .rejects.toBeInstanceOf(ForbiddenException);
    harness.setRun(lifeRun({ status: 'queued' }));
    await expect(harness.service.dispatch(dispatchInput))
      .rejects.toBeInstanceOf(ConflictException);
    harness.setRun(null);
    await expect(harness.service.dispatch(dispatchInput))
      .rejects.toBeInstanceOf(ForbiddenException);
  });

  it('refuses unregistered, revoked or mismatched devices', async () => {
    const harness = createHarness();
    harness.setDevice(null);
    await expect(harness.service.dispatch(dispatchInput))
      .rejects.toBeInstanceOf(ForbiddenException);
    harness.setDevice({
      id: 'device-1', userId: 'user-1', subjectId: 'person_1',
      bodyId: 'iphone_1', status: 'revoked',
    });
    await expect(harness.service.dispatch(dispatchInput))
      .rejects.toBeInstanceOf(ForbiddenException);
    harness.setDevice({
      id: 'device-1', userId: 'someone-else', subjectId: 'person_1',
      bodyId: 'iphone_1', status: 'active',
    });
    await expect(harness.service.dispatch(dispatchInput))
      .rejects.toBeInstanceOf(ForbiddenException);
  });
});

describe('OloDeviceActionService receipts', () => {
  it('walks submitted -> verified with evidence and run audit each step', async () => {
    const { service, auditRows } = createHarness();
    const action = await service.dispatch(dispatchInput);
    await service.reportReceipt(device, action.id, {
      status: 'submitted', evidence: {}, summary: 'claimed',
      localConfirmation: 'not_required',
    });
    const verified = await service.reportReceipt(device, action.id, {
      status: 'verified', providerRef: 'reminder-1',
      evidence: { providerReadback: 'reminder-1' },
      summary: 'read back', localConfirmation: 'not_required',
    });
    expect(verified).toMatchObject({
      status: 'verified', providerRef: 'reminder-1',
      evidence: { providerReadback: 'reminder-1' },
      localConfirmation: 'not_required', runId: 'run_1',
    });
    const receiptAudits = auditRows.filter(
      row => row.action === OLO_DEVICE_ACTION_RECEIPT_ACTION,
    );
    expect(receiptAudits).toHaveLength(2);
    expect(receiptAudits[1]).toMatchObject({
      runId: 'run_1', authorization: 'receipt-only',
      inputJson: expect.objectContaining({
        status: 'verified', evidenceKeys: ['providerReadback'], late: false,
      }),
    });
    // Evidence bodies stay out of audit input.
    expect(JSON.stringify(receiptAudits)).not.toContain('read back');
  });

  it('replays identical receipts without duplicate audit, rejects conflicts', async () => {
    const { service, auditRows } = createHarness();
    const action = await service.dispatch(dispatchInput);
    const body = {
      status: 'verified', providerRef: 'reminder-1',
      evidence: { providerReadback: 'reminder-1' }, summary: 'ok',
    };
    await service.reportReceipt(device, action.id, body);
    const auditCount = auditRows.length;
    const replay = await service.reportReceipt(device, action.id, body);
    expect(replay.status).toBe('verified');
    expect(auditRows).toHaveLength(auditCount);
    await expect(service.reportReceipt(device, action.id, {
      ...body, evidence: { providerReadback: 'different' },
    })).rejects.toBeInstanceOf(ConflictException);
    await expect(service.reportReceipt(device, action.id, {
      status: 'rejected', evidence: {}, summary: 'late reject',
    })).rejects.toBeInstanceOf(ConflictException);
  });

  it('hides actions from other devices and refuses invalid reports', async () => {
    const { service } = createHarness();
    const action = await service.dispatch(dispatchInput);
    await expect(service.reportReceipt(
      { ...device, deviceId: 'device-2' }, action.id,
      { status: 'submitted', evidence: {}, summary: '' },
    )).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.reportReceipt(device, action.id, {
      status: 'prepared', evidence: {}, summary: '',
    })).rejects.toThrow('Invalid device action receipt');
    await expect(service.reportReceipt(device, action.id, {
      status: 'verified', evidence: {}, summary: 'no evidence',
    })).rejects.toThrow('Invalid device action receipt');
    await expect(service.reportReceipt(device, action.id, {
      status: 'submitted', evidence: {}, summary: '',
      permissionDecision: 'allow',
    })).rejects.toThrow('Invalid device action receipt');
    await expect(service.reportReceipt(device, action.id, {
      status: 'submitted',
      evidence: JSON.parse('{"__proto__":"polluted"}'), summary: '',
    })).rejects.toThrow('Invalid device action receipt');
    expect(({} as any).polluted).toBeUndefined();
  });

  it('sweeps expired prepared actions and accepts late verified facts', async () => {
    const { service, actions, auditRows } = createHarness();
    const action = await service.dispatch(dispatchInput);
    actions[0].expiresAt = new Date(Date.now() - 1000);
    expect(await service.listForDevice(device)).toEqual([]);
    expect(actions[0].status).toBe('expired');
    expect(auditRows.some(row => row.action === OLO_DEVICE_ACTION_EXPIRED_ACTION)).toBe(true);
    const late = await service.reportReceipt(device, action.id, {
      status: 'verified', providerRef: 'reminder-1',
      evidence: { providerReadback: 'reminder-1' }, summary: 'done before expiry',
    });
    expect(late.status).toBe('verified');
    const receiptAudit = auditRows.find(
      row => row.action === OLO_DEVICE_ACTION_RECEIPT_ACTION,
    );
    expect(receiptAudit?.inputJson.late).toBe(true);
  });

  it('lists claimable actions oldest first for the owning device only', async () => {
    const { service } = createHarness();
    const first = await service.dispatch(dispatchInput);
    const second = await service.dispatch({ ...dispatchInput, toolCallId: 'tc_2' });
    const listed = await service.listForDevice(device);
    expect(listed.map(item => item.id)).toEqual([first.id, second.id]);
    expect(await service.listForDevice({ ...device, deviceId: 'device-2' })).toEqual([]);
    expect((await service.listForRun('user-1', 'run_1')).map(item => item.id))
      .toEqual([first.id, second.id]);
    expect(await service.listForRun('someone-else', 'run_1')).toEqual([]);
    await expect(service.getForUser('someone-else', first.id))
      .rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('OloDeviceActionService local receipts', () => {
  const localReceipt = {
    id: 'act_local-1',
    capability: 'apple.reminders.create.v1',
    toolName: 'device_reminder_create',
    arguments: { title: '买牛奶', dueDate: '2027-01-01T01:00:00.000Z' },
    status: 'verified',
    providerRef: 'reminder-9',
    evidence: { providerReadback: 'reminder-9' },
    summary: 'created on device',
    localConfirmation: 'confirmed',
  };

  it('records a local receipt as an audit fact with no Run linkage', async () => {
    const { service, auditRows } = createHarness();
    const recorded = await service.reportLocalReceipt(device, localReceipt);
    expect(recorded).toMatchObject({
      origin: 'local', status: 'verified', runId: null,
      toolCallId: null, localConfirmation: 'confirmed',
    });
    expect(auditRows).toEqual([expect.objectContaining({
      action: OLO_DEVICE_ACTION_LOCAL_RECEIPT_ACTION,
      authorization: 'receipt-only',
    })]);
    expect(auditRows[0].runId).toBeUndefined();
  });

  it('is idempotent, conflicts on changed payload, rejects non-terminal', async () => {
    const { service, actions } = createHarness();
    await service.reportLocalReceipt(device, localReceipt);
    await service.reportLocalReceipt(device, localReceipt);
    expect(actions).toHaveLength(1);
    await expect(service.reportLocalReceipt(device, {
      ...localReceipt, summary: 'changed',
    })).rejects.toBeInstanceOf(ConflictException);
    await expect(service.reportLocalReceipt(device, {
      ...localReceipt, id: 'act_local-2', status: 'submitted',
    })).rejects.toThrow('Invalid local device action receipt');
    await expect(service.reportLocalReceipt(device, {
      ...localReceipt, id: 'act_local-3', permissionDecision: 'confirmed',
    })).rejects.toThrow('Invalid local device action receipt');
  });

  it('server receipts cannot be reported against a local action', async () => {
    const { service } = createHarness();
    await service.reportLocalReceipt(device, localReceipt);
    await expect(service.reportReceipt(device, localReceipt.id, {
      status: 'verified', evidence: { providerReadback: 'x' }, summary: '',
    })).rejects.toBeInstanceOf(ConflictException);
  });
});

describe('canTransitionDeviceAction', () => {
  it('is forward-only with terminal verified/rejected', () => {
    expect(canTransitionDeviceAction('prepared', 'submitted')).toBe(true);
    expect(canTransitionDeviceAction('prepared', 'verified')).toBe(true);
    expect(canTransitionDeviceAction('completed', 'accepted')).toBe(false);
    expect(canTransitionDeviceAction('verified', 'rejected')).toBe(false);
    expect(canTransitionDeviceAction('rejected', 'verified')).toBe(false);
    expect(canTransitionDeviceAction('outcome_unknown', 'verified')).toBe(true);
    expect(canTransitionDeviceAction('expired', 'verified')).toBe(true);
    expect(canTransitionDeviceAction('expired', 'prepared')).toBe(false);
    expect(canTransitionDeviceAction('submitted', 'submitted')).toBe(true);
  });
});
