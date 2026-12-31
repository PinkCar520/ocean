import { z } from 'zod';

/**
 * Runtime bindings for schemas/domain.schema.json — the single source of
 * truth shared by Ocean (TypeScript) and OLO (Python/Swift).
 *
 * Keep this file structurally aligned with the JSON Schema `$defs`; the
 * drift test in domain.spec.ts fails when the two diverge.
 */

// Strict ISO 8601 date-time with an explicit offset: naive
// timestamps (no Z/offset) and non-ISO strings Date.parse would
// otherwise accept are rejected as ambiguous evidence.
const rfc3339Schema = z.string().datetime({ offset: true });

export const sensitivitySchema = z.enum([
  'public',
  'personal',
  'sensitive',
  'restricted',
]);

export const observationSourceSchema = z
  .object({
    provider: z.string().min(1),
    bodyId: z.string().min(1),
    sourceRef: z.string().min(1),
  })
  .strict();

export const observationSchema = z
  .object({
    id: z.string().regex(/^obs_/),
    schemaVersion: z.literal(1),
    subjectId: z.string().min(1),
    kind: z.string().min(1),
    payload: z
      .record(z.string().max(128), z.string().max(2000))
      .refine((payload) => Object.keys(payload).length <= 64, {
        message: 'payload has too many entries',
      })
      .refine((payload) => (payload.title?.length ?? 0) <= 500, {
        message: 'payload title is too long',
      }),
    source: observationSourceSchema,
    observedAt: rfc3339Schema,
    receivedAt: rfc3339Schema,
    validUntil: rfc3339Schema.nullable().optional(),
    confidence: z.number().min(0).max(1),
    sensitivity: sensitivitySchema,
    permissionScope: z.string().min(1),
  })
  .strict();

export const intentSchema = z
  .object({
    id: z.string().regex(/^task_/),
    subjectId: z.string().min(1),
    rawIntent: z.string().min(1),
  })
  .strict();

export const capabilitySchema = z
  .object({
    capability: z.string().min(1),
    execution: z.enum(['device', 'server']),
    sideEffect: z.enum(['read', 'reversible_write', 'irreversible_write']),
    supportsIdempotency: z.boolean(),
    supportsQuery: z.boolean(),
    supportsCancel: z.boolean(),
  })
  .strict();

export const deviceActionStatusSchema = z.enum([
  'prepared',
  'submitted',
  'accepted',
  'rejected',
  'outcome_unknown',
  'completed',
  'verified',
  'expired',
]);

export const deviceActionOriginSchema = z.enum(['server', 'local']);

/**
 * A device-reported local confirmation fact (docs/specs/olo-device.md). It is
 * recorded for audit display only: it never authorizes a server
 * action and is never an input to server permission decisions.
 */
export const localConfirmationReportSchema = z.enum([
  'confirmed',
  'denied',
  'not_required',
]);

const deviceActionArgumentsSchema = z
  .record(z.string().min(1).max(128), z.string().max(2000))
  .refine((value) => Object.keys(value).length <= 32, {
    message: 'arguments has too many entries',
  })
  .refine(
    (value) => Object.keys(value).every(
      (key) => key !== '__proto__' && key !== 'constructor' && key !== 'prototype',
    ),
    { message: 'arguments contains a reserved key' },
  );

export const deviceActionSchema = z
  .object({
    id: z.string().regex(/^act_[A-Za-z0-9_-]{1,160}$/),
    capability: z.string().min(1).max(200),
    toolName: z.string().min(1).max(200),
    origin: deviceActionOriginSchema,
    status: deviceActionStatusSchema,
    arguments: deviceActionArgumentsSchema,
    runId: z.string().min(1).nullable().optional(),
    toolCallId: z.string().min(1).nullable().optional(),
    providerRef: z.string().min(1).max(500).nullable().optional(),
    summary: z.string().max(2000),
    evidence: deviceActionArgumentsSchema,
    localConfirmation: localConfirmationReportSchema.optional(),
    expiresAt: rfc3339Schema.nullable().optional(),
    createdAt: rfc3339Schema,
    updatedAt: rfc3339Schema,
  })
  .strict();

/** Receipt for a server-dispatched device action. The device reports
 * execution facts; the server alone decided whether it may run. */
export const deviceActionReceiptReportSchema = z
  .object({
    status: z.enum([
      'submitted',
      'accepted',
      'rejected',
      'outcome_unknown',
      'completed',
      'verified',
    ]),
    providerRef: z.string().min(1).max(500).nullable().optional(),
    evidence: deviceActionArgumentsSchema,
    summary: z.string().max(2000),
    localConfirmation: localConfirmationReportSchema.optional(),
  })
  .strict()
  .refine(
    (value) => value.status !== 'verified' || Object.keys(value.evidence).length > 0,
    { message: 'verified receipt requires read-back evidence' },
  );

/** Receipt for a device-local action that never went through a server
 * Run. Reporting it creates an audit record only. */
export const localDeviceActionReceiptSchema = z
  .object({
    id: z.string().regex(/^act_[A-Za-z0-9_-]{1,160}$/),
    capability: z.string().min(1).max(200),
    toolName: z.string().min(1).max(200),
    arguments: deviceActionArgumentsSchema,
    status: z.enum(['rejected', 'outcome_unknown', 'completed', 'verified']),
    providerRef: z.string().min(1).max(500).nullable().optional(),
    evidence: deviceActionArgumentsSchema,
    summary: z.string().max(2000),
    localConfirmation: localConfirmationReportSchema,
  })
  .strict()
  .refine(
    (value) => value.status !== 'verified' || Object.keys(value.evidence).length > 0,
    { message: 'verified receipt requires read-back evidence' },
  );

export const deviceActionListSchema = z
  .object({ items: z.array(deviceActionSchema) })
  .strict();

export type SensitivityContract = z.infer<typeof sensitivitySchema>;
export type ObservationSourceContract = z.infer<typeof observationSourceSchema>;
export type ObservationContract = z.infer<typeof observationSchema>;
export type IntentContract = z.infer<typeof intentSchema>;
export type CapabilityContract = z.infer<typeof capabilitySchema>;
export type DeviceActionStatusContract = z.infer<
  typeof deviceActionStatusSchema
>;
export type DeviceActionOriginContract = z.infer<
  typeof deviceActionOriginSchema
>;
export type LocalConfirmationReportContract = z.infer<
  typeof localConfirmationReportSchema
>;
export type DeviceActionContract = z.infer<typeof deviceActionSchema>;
export type DeviceActionReceiptReportContract = z.infer<
  typeof deviceActionReceiptReportSchema
>;
export type LocalDeviceActionReceiptContract = z.infer<
  typeof localDeviceActionReceiptSchema
>;
export type DeviceActionListContract = z.infer<typeof deviceActionListSchema>;

const deviceIdSchema = z.string().min(1).max(200)
  .refine((value) => value.trim().length > 0 && !value.includes('\u0000'));

export const deviceStatusSchema = z.enum(['active', 'revoked', 'deregistered']);

export const deviceRegistrationSchema = z
  .object({
    subjectId: deviceIdSchema,
    bodyId: deviceIdSchema,
    name: z.string().trim().min(1).max(128).optional(),
    platform: z.string().trim().min(1).max(64).optional(),
  })
  .strict();

export const deviceSchema = z
  .object({
    id: z.string().min(1),
    subjectId: deviceIdSchema,
    bodyId: deviceIdSchema,
    name: z.string().max(128).nullable().optional(),
    platform: z.string().max(64).nullable().optional(),
    status: deviceStatusSchema,
    credentialVersion: z.number().int().min(1),
    lastSeenAt: rfc3339Schema.nullable().optional(),
    revokedAt: rfc3339Schema.nullable().optional(),
    deregisteredAt: rfc3339Schema.nullable().optional(),
    createdAt: rfc3339Schema,
    updatedAt: rfc3339Schema,
  })
  .strict();

/** Registration and rotation responses. The plaintext credential is
 * returned exactly once; only its hash is stored server-side. */
export const deviceCredentialSchema = z
  .object({
    device: deviceSchema,
    credential: z.string().regex(/^ocean_olo_[0-9a-f]{64}$/),
  })
  .strict();

export const deviceRevocationSchema = z
  .object({
    reason: z.string().trim().min(1).max(500).optional(),
  })
  .strict();

export type DeviceStatusContract = z.infer<typeof deviceStatusSchema>;
export type DeviceRegistrationContract = z.infer<typeof deviceRegistrationSchema>;
export type DeviceContract = z.infer<typeof deviceSchema>;
export type DeviceCredentialContract = z.infer<typeof deviceCredentialSchema>;
export type DeviceRevocationContract = z.infer<typeof deviceRevocationSchema>;

/**
 * Observation ingest envelope. `sequence` is the device outbox order:
 * strictly increasing per device at the sender. The server accepts
 * late (out-of-order) arrivals and reports gaps instead of blocking,
 * because a lost sequence must not stall every later observation;
 * the same sequence carrying a different observation is a conflict.
 * Idempotency is carried by the Idempotency-Key header, not the body.
 */
export const observationIngestSchema = z
  .object({
    observation: observationSchema,
    // Stored in a Postgres Int column; reject past int32 up front
    // instead of failing the insert.
    sequence: z.number().int().min(1).max(2147483647),
  })
  .strict();

export const memoryDecisionSchema = z.enum(['store', 'ask', 'reject']);

export const observationIngestResultSchema = z
  .object({
    observationId: z.string().regex(/^obs_/),
    created: z.boolean(),
    sequence: z.number().int().min(1).max(2147483647),
    lastSequence: z.number().int().min(0).max(2147483647),
    gapDetected: z.boolean(),
    outOfOrder: z.boolean(),
    suggestionCount: z.number().int().min(0),
    // Present when the observation carried a memory candidate
    // (kind "memory.candidate"): the adjudication outcome and, on
    // store/ask, the unified-memory row it landed in.
    memoryDecision: memoryDecisionSchema.optional(),
    memoryId: z.string().min(1).optional(),
  })
  .strict();

/**
 * Unified-memory snapshot for a registered device: the read-only
 * cache source. Only active life-domain memories are ever included;
 * pending candidates are counted, never shipped as recallable facts.
 */
export const memorySnapshotItemSchema = z
  .object({
    id: z.string().min(1),
    content: z.string().min(1),
    type: z.enum(['note', 'reminder', 'preference', 'diary']),
    tags: z.array(z.string()),
    source: z.enum(['chat', 'olo', 'code']),
    visibility: z.literal('life'),
    sensitivity: z.enum(['public', 'personal', 'sensitive']),
    confidence: z.number().min(0).max(1),
    createdAt: rfc3339Schema,
    updatedAt: rfc3339Schema,
  })
  .strict();

export const memorySnapshotSchema = z
  .object({
    items: z.array(memorySnapshotItemSchema),
    pendingCount: z.number().int().min(0),
    generatedAt: rfc3339Schema,
  })
  .strict();

export const proactiveNotificationStatusSchema = z.enum([
  'pending',
  'read',
  'acted',
  'dismissed',
]);

/** Localized status labels for the in-app notification center. */
export const PROACTIVE_NOTIFICATION_STATUS_LABELS: Record<
  z.infer<typeof proactiveNotificationStatusSchema>,
  string
> = {
  pending: '待处理',
  read: '已读',
  acted: '已行动',
  dismissed: '已忽略',
};

export const proactiveNotificationSchema = z
  .object({
    id: z.string().min(1),
    subjectId: z.string().min(1),
    eventKey: z.string().min(1),
    kind: z.string().min(1),
    message: z.string().min(1),
    observationId: z.string().regex(/^obs_/),
    status: proactiveNotificationStatusSchema,
    statusLabel: z.string().min(1),
    proposedAt: rfc3339Schema,
    readAt: rfc3339Schema.nullable().optional(),
    actedAt: rfc3339Schema.nullable().optional(),
    dismissedAt: rfc3339Schema.nullable().optional(),
    createdAt: rfc3339Schema,
    updatedAt: rfc3339Schema,
  })
  .strict();

export const proactiveNotificationActionSchema = z.enum([
  'read',
  'acted',
  'dismissed',
]);

export const proactiveNotificationStatusUpdateSchema = z
  .object({
    status: proactiveNotificationActionSchema,
  })
  .strict();

/** Notification-center list envelope (HTTP surface, not a domain row). */
export const proactiveNotificationListSchema = z
  .object({
    items: z.array(proactiveNotificationSchema),
    unreadCount: z.number().int().min(0),
    emptyMessage: z.string().min(1).nullable(),
  })
  .strict();

export type MemoryDecisionContract = z.infer<typeof memoryDecisionSchema>;
export type MemorySnapshotItemContract = z.infer<typeof memorySnapshotItemSchema>;
export type MemorySnapshotContract = z.infer<typeof memorySnapshotSchema>;
export type ObservationIngestContract = z.infer<typeof observationIngestSchema>;
export type ObservationIngestResultContract = z.infer<
  typeof observationIngestResultSchema
>;
export type ProactiveNotificationStatusContract = z.infer<
  typeof proactiveNotificationStatusSchema
>;
export type ProactiveNotificationContract = z.infer<
  typeof proactiveNotificationSchema
>;
export type ProactiveNotificationActionContract = z.infer<
  typeof proactiveNotificationActionSchema
>;
export type ProactiveNotificationStatusUpdateContract = z.infer<
  typeof proactiveNotificationStatusUpdateSchema
>;
export type ProactiveNotificationListContract = z.infer<
  typeof proactiveNotificationListSchema
>;
