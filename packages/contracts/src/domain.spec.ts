import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import {
  capabilitySchema,
  deviceActionListSchema,
  deviceActionOriginSchema,
  deviceActionReceiptReportSchema,
  deviceActionSchema,
  deviceActionStatusSchema,
  localConfirmationReportSchema,
  localDeviceActionReceiptSchema,
  deviceCredentialSchema,
  deviceRegistrationSchema,
  deviceRevocationSchema,
  deviceSchema,
  deviceStatusSchema,
  intentSchema,
  memoryDecisionSchema,
  memorySnapshotItemSchema,
  memorySnapshotSchema,
  observationIngestResultSchema,
  observationIngestSchema,
  observationSchema,
  proactiveNotificationActionSchema,
  proactiveNotificationSchema,
  proactiveNotificationStatusSchema,
  proactiveNotificationStatusUpdateSchema,
  observationSourceSchema,
  sensitivitySchema,
} from './index.js';

const schemaPath = fileURLToPath(
  new URL('../schemas/domain.schema.json', import.meta.url),
);
const domainSchema = JSON.parse(readFileSync(schemaPath, 'utf8')) as {
  $defs: Record<string, unknown>;
};

describe('OLO domain contract bindings', () => {
  it('covers every $defs entry in the shared JSON Schema', () => {
    expect(Object.keys(domainSchema.$defs).sort()).toEqual(
      [
        'Sensitivity',
        'Source',
        'Observation',
        'Intent',
        'Capability',
        'DeviceActionStatus',
        'DeviceActionOrigin',
        'LocalConfirmationReport',
        'DeviceAction',
        'DeviceActionReceiptReport',
        'LocalDeviceActionReceipt',
        'DeviceActionList',
        'DeviceStatus',
        'DeviceRegistration',
        'Device',
        'DeviceCredential',
        'DeviceRevocation',
        'ObservationIngest',
        'ObservationIngestResult',
        'MemoryDecision',
        'MemorySnapshotItem',
        'MemorySnapshot',
        'ProactiveNotificationStatus',
        'ProactiveNotification',
        'ProactiveNotificationAction',
        'ProactiveNotificationStatusUpdate',
      ].sort(),
    );
  });

  it('exposes a schema for each definition', () => {
    for (const schema of [
      sensitivitySchema,
      observationSourceSchema,
      observationIngestResultSchema,
  observationIngestSchema,
  observationSchema,
  proactiveNotificationActionSchema,
  proactiveNotificationSchema,
  proactiveNotificationStatusSchema,
  proactiveNotificationStatusUpdateSchema,
      intentSchema,
  memoryDecisionSchema,
  memorySnapshotItemSchema,
  memorySnapshotSchema,
      capabilitySchema,
      deviceActionStatusSchema,
      deviceActionOriginSchema,
      localConfirmationReportSchema,
      deviceActionSchema,
      deviceActionReceiptReportSchema,
      localDeviceActionReceiptSchema,
      deviceActionListSchema,
      deviceStatusSchema,
      deviceRegistrationSchema,
      deviceSchema,
      deviceCredentialSchema,
      deviceRevocationSchema,
      observationIngestSchema,
      observationIngestResultSchema,
      proactiveNotificationStatusSchema,
      proactiveNotificationSchema,
      proactiveNotificationActionSchema,
      proactiveNotificationStatusUpdateSchema,
    ]) {
      expect(schema).toBeDefined();
    }
  });

  it('accepts a valid capability descriptor', () => {
    const descriptor = {
      capability: 'local.file_read',
      execution: 'device',
      sideEffect: 'read',
      supportsIdempotency: true,
      supportsQuery: true,
      supportsCancel: false,
    };

    expect(capabilitySchema.parse(descriptor)).toEqual(descriptor);
  });

  it('rejects an unknown side effect class', () => {
    const result = capabilitySchema.safeParse({
      capability: 'local.file_edit',
      execution: 'device',
      sideEffect: 'write',
      supportsIdempotency: true,
      supportsQuery: false,
      supportsCancel: false,
    });

    expect(result.success).toBe(false);
  });

  it('round-trips a device registration and one-time credential', () => {
    const registration = {
      subjectId: 'person_1', bodyId: 'iphone_1', name: 'Phone', platform: 'ios',
    };
    expect(deviceRegistrationSchema.parse(registration)).toEqual(registration);
    const issued = {
      device: {
        id: 'device_1', subjectId: 'person_1', bodyId: 'iphone_1',
        name: 'Phone', platform: 'ios', status: 'active',
        credentialVersion: 1, lastSeenAt: null, revokedAt: null,
        deregisteredAt: null,
        createdAt: '2026-12-31T00:00:00+08:00',
        updatedAt: '2026-12-31T00:00:00+08:00',
      },
      credential: `ocean_olo_${'a'.repeat(64)}`,
    };
    expect(deviceCredentialSchema.parse(issued)).toEqual(issued);
    expect(deviceCredentialSchema.safeParse({
      ...issued, credential: 'ocean_sk_fixture',
    }).success).toBe(false);
    expect(deviceRevocationSchema.parse({ reason: 'lost' })).toEqual({ reason: 'lost' });
    expect(deviceRevocationSchema.parse({})).toEqual({});
  });

  it('round-trips an observation ingest and a proactive notification', () => {
    const ingest = {
      sequence: 7,
      observation: {
        id: 'obs_1', schemaVersion: 1, subjectId: 'person_1',
        kind: 'calendar.event',
        payload: { eventId: 'flight_1', proactiveOptIn: 'true' },
        source: { provider: 'fixture', bodyId: 'iphone_1', sourceRef: 'obs_1' },
        observedAt: '2026-12-31T00:00:00+08:00',
        receivedAt: '2026-12-31T00:00:00+08:00',
        validUntil: null, confidence: 1, sensitivity: 'personal',
        permissionScope: 'calendar.read',
      },
    };
    expect(observationIngestSchema.parse(ingest)).toEqual(ingest);
    expect(observationIngestSchema.safeParse({ ...ingest, sequence: 0 }).success)
      .toBe(false);
    expect(
      observationIngestSchema.safeParse({ ...ingest, sequence: 2147483648 }).success,
    ).toBe(false);
    // Naive and non-ISO envelope timestamps are rejected.
    for (const observedAt of ['2026-12-31T00:00:00', 'Dec 31, 2026', '2026-12-31']) {
      expect(
        observationIngestSchema.safeParse({
          ...ingest,
          observation: { ...ingest.observation, observedAt },
        }).success,
      ).toBe(false);
    }
    expect(
      observationIngestSchema.safeParse({
        ...ingest,
        observation: {
          ...ingest.observation,
          payload: { title: 'x'.repeat(501) },
        },
      }).success,
    ).toBe(false);
    const notification = {
      id: 'note_1', subjectId: 'person_1', eventKey: 'flight_1',
      kind: 'upcoming_calendar_event', message: '机场出发即将开始，是否需要提前准备？',
      observationId: 'obs_1', status: 'pending', statusLabel: '待处理',
      proposedAt: '2026-12-31T00:00:00+08:00', readAt: null,
      actedAt: null, dismissedAt: null,
      createdAt: '2026-12-31T00:00:00+08:00',
      updatedAt: '2026-12-31T00:00:00+08:00',
    };
    expect(proactiveNotificationSchema.parse(notification)).toEqual(notification);
    expect(proactiveNotificationStatusUpdateSchema.parse({ status: 'read' }))
      .toEqual({ status: 'read' });
    expect(proactiveNotificationStatusUpdateSchema.safeParse({ status: 'pending' }).success)
      .toBe(false);
  });

  it('round-trips a device action and its receipt report', () => {
    const action = {
      id: 'act_01',
      capability: 'apple.reminders.create.v1',
      toolName: 'device_reminder_create',
      origin: 'server',
      status: 'prepared',
      arguments: { title: 'Buy milk', dueDate: '2027-01-01T09:00:00+08:00' },
      runId: 'run_1',
      toolCallId: 'call_1',
      providerRef: null,
      summary: '',
      evidence: {},
      expiresAt: '2027-01-02T09:00:00+08:00',
      createdAt: '2027-01-01T08:00:00+08:00',
      updatedAt: '2027-01-01T08:00:00+08:00',
    };
    expect(deviceActionSchema.parse(action)).toEqual(action);
    expect(deviceActionListSchema.parse({ items: [action] }))
      .toEqual({ items: [action] });

    const report = {
      status: 'verified',
      providerRef: 'reminder_1',
      evidence: { identifier: 'reminder_1' },
      summary: 'Verified by read-back',
      localConfirmation: 'confirmed',
    };
    expect(deviceActionReceiptReportSchema.parse(report)).toEqual(report);
    // A verified receipt without read-back evidence is not a receipt.
    expect(deviceActionReceiptReportSchema.safeParse({
      ...report, evidence: {},
    }).success).toBe(false);
    // The device cannot report server-owned states.
    expect(deviceActionReceiptReportSchema.safeParse({
      ...report, status: 'prepared',
    }).success).toBe(false);
    // No permission-decision field exists to smuggle authorization in.
    expect(deviceActionReceiptReportSchema.safeParse({
      ...report, permissionDecision: 'confirmed',
    }).success).toBe(false);
  });

  it('round-trips a local device action receipt as fact only', () => {
    const receipt = {
      id: 'act_local_1',
      capability: 'apple.alarms.schedule.v1',
      toolName: 'wake.alarm.schedule',
      arguments: { wakeDate: '2027-01-01T07:00:00+08:00' },
      status: 'verified',
      providerRef: 'alarm_1',
      evidence: { alarmID: 'alarm_1' },
      summary: 'Verified by read-back',
      localConfirmation: 'confirmed',
    };
    expect(localDeviceActionReceiptSchema.parse(receipt)).toEqual(receipt);
    expect(localDeviceActionReceiptSchema.safeParse({
      ...receipt, status: 'prepared',
    }).success).toBe(false);
  });
});
