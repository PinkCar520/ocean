import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';
import { createHash } from 'node:crypto';
import {
  observationIngestSchema,
  proactiveNotificationStatusSchema,
  proactiveNotificationStatusUpdateSchema,
  PROACTIVE_NOTIFICATION_STATUS_LABELS,
  type MemorySnapshotContract,
  type ObservationIngestResultContract,
  type ProactiveNotificationActionContract,
  type ProactiveNotificationContract,
  type ProactiveNotificationListContract,
  type ProactiveNotificationStatusContract,
} from '@ocean/contracts';
import { priceTierAt } from '@ocean/core';
import { AuditService } from '../audit/audit.service';
import {
  adjudicateAndSaveMemory,
  listMemories,
  memoryGloballyEnabled,
} from '../life/memory-store';
import { SpaceService } from '../space/space.service';
import type { AuthenticatedOloDevice } from './olo-device.service';
import {
  assembleContextView,
  ProactiveDecisionEngine,
  PROACTIVE_COOLDOWN_MS,
  type ContextObservation,
} from './olo-context';

export const OLO_OBSERVATION_INGESTED_ACTION = 'olo.observation.ingested';
/** Observation kind carrying a unified-memory candidate (DESIGN.md
 * §4.6): payload.content is the fact; payload.type/tags (comma
 * separated) and payload.sensitiveTopic ('true' when set) ride
 * along. Explicitness claims in the payload are ignored. The
 * device offline queue submits
 * candidates through this same ingest path, so ordering and
 * idempotency are the observation outbox semantics. */
export const MEMORY_CANDIDATE_KIND = 'memory.candidate';
export const OLO_OBSERVATION_REJECTED_ACTION = 'olo.observation.rejected';
export const OLO_PROACTIVE_SUGGESTED_ACTION = 'olo.proactive.suggested';
export const OLO_NOTIFICATION_READ_ACTION = 'olo.notification.read';
export const OLO_NOTIFICATION_ACTED_ACTION = 'olo.notification.acted';
export const OLO_NOTIFICATION_DISMISSED_ACTION = 'olo.notification.dismissed';

const MAX_CONTEXT_OBSERVATIONS = 500;
const MAX_IDEMPOTENCY_KEY_LENGTH = 200;

/** Allowed notification transitions; acted/dismissed are terminal. */
const TRANSITIONS: Record<
  ProactiveNotificationStatusContract,
  ProactiveNotificationActionContract[]
> = {
  pending: ['read', 'acted', 'dismissed'],
  read: ['acted', 'dismissed'],
  acted: [],
  dismissed: [],
};

type NotificationRow = {
  id: string;
  userId: string;
  subjectId: string;
  eventKey: string;
  kind: string;
  message: string;
  observationId: string;
  status: string;
  proposedAt: Date;
  readAt: Date | null;
  actedAt: Date | null;
  dismissedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

function toNotificationContract(row: NotificationRow): ProactiveNotificationContract {
  const status = row.status as ProactiveNotificationStatusContract;
  return {
    id: row.id,
    subjectId: row.subjectId,
    eventKey: row.eventKey,
    kind: row.kind,
    message: row.message,
    observationId: row.observationId,
    status,
    statusLabel: PROACTIVE_NOTIFICATION_STATUS_LABELS[status],
    proposedAt: row.proposedAt.toISOString(),
    readAt: row.readAt?.toISOString() ?? null,
    actedAt: row.actedAt?.toISOString() ?? null,
    dismissedAt: row.dismissedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, item]) => item !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return `{${entries
    .map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`)
    .join(',')}}`;
}

/**
 * Observation ingest and the proactive notification center.
 *
 * Ingest is event-driven: a newly stored observation immediately
 * re-evaluates the subject's current context view with the rule
 * engine, and any suggestion lands in the notification center and in
 * audit in the same transaction. Rule evaluation never calls a paid
 * model at any price tier; the tier at evaluation time and the zero
 * model cost are recorded on the row and in audit so cost stays
 * queryable if a model-backed evaluator is ever added behind the
 * same surface (peak tier must then degrade to rules or defer).
 *
 * Ordering: `sequence` is the device outbox order. Gaps and late
 * (out-of-order) arrivals are accepted and reported, never blocked,
 * so one lost sequence cannot stall the outbox; the same sequence
 * carrying a different observation is a conflict.
 */
@Injectable()
export class OloContextService {
  constructor(
    @Inject('PRISMA_CLIENT') private readonly prisma: PrismaClient,
    @Optional() private readonly audit?: AuditService,
  ) {}

  async ingest(
    device: AuthenticatedOloDevice,
    value: unknown,
    idempotencyKey: string | undefined,
    now: Date = new Date(),
  ): Promise<ObservationIngestResultContract> {
    const key = (idempotencyKey ?? '').trim();
    if (!key || key.length > MAX_IDEMPOTENCY_KEY_LENGTH) {
      throw new BadRequestException('Idempotency-Key header is required.');
    }
    const parsed = observationIngestSchema.safeParse(value);
    if (!parsed.success) {
      throw new BadRequestException('Invalid observation ingest.');
    }
    const { observation, sequence } = parsed.data;
    if (
      observation.subjectId !== device.subjectId ||
      observation.source.bodyId !== device.bodyId
    ) {
      await this.recordRejection(device, {
        deviceId: device.deviceId,
        subjectId: observation.subjectId,
        bodyId: observation.source.bodyId,
        reason: 'identity_mismatch',
      });
      throw new ForbiddenException('Device identity does not match this observation.');
    }
    const payloadHash = createHash('sha256')
      .update(canonicalJson(parsed.data))
      .digest('hex');
    const spaceId = SpaceService.lifeSpaceIdFor(device.userId);
    try {
      return await this.prisma.$transaction(async (tx) => {
        // Serialize ingest per device for the whole transaction:
        // the sequence/watermark checks and the cooldown seed read
        // in evaluate() are check-then-act, so concurrent ingests
        // from one device could otherwise both pass the sequence
        // check, regress the watermark, or both miss the other's
        // suggestion and break cooldown. Same advisory-lock pattern
        // as attachment quota; released at transaction end.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`olo-observation-ingest:${device.deviceId}`}))`;
        const replay = async (
          row: { id: string; sequence: number; payloadHash: string; userId: string },
        ): Promise<ObservationIngestResultContract> => {
          if (row.userId !== device.userId || row.payloadHash !== payloadHash) {
            throw new ConflictException(
              'Observation id or idempotency key reused with different payload.',
            );
          }
          const deviceRow = await tx.oloDevice.findUnique({
            where: { id: device.deviceId },
            select: { lastObservationSequence: true },
          });
          // Resolve the row the first ingest landed in: by sourceRef,
          // or — when that candidate deduplicated onto a pre-existing
          // twin that keeps its original provenance — by the exact
          // life-domain content. Without the fallback a replayed
          // store/ask would misreport as reject.
          const priorMemory = observation.kind === MEMORY_CANDIDATE_KIND
            ? (await tx.lifeMemory.findFirst({
                where: { spaceId, sourceRef: row.id },
                select: { id: true, status: true },
              })) ??
              (observation.payload.content?.trim()
                ? await tx.lifeMemory.findFirst({
                    where: {
                      spaceId,
                      visibility: 'life',
                      content: observation.payload.content.trim(),
                    },
                    orderBy: { updatedAt: 'desc' },
                    select: { id: true, status: true },
                  })
                : null)
            : null;
          return {
            observationId: row.id,
            created: false,
            sequence: row.sequence,
            lastSequence: deviceRow?.lastObservationSequence ?? row.sequence,
            gapDetected: false,
            outOfOrder: false,
            suggestionCount: 0,
            ...(observation.kind === MEMORY_CANDIDATE_KIND
              ? {
                  memoryDecision: priorMemory
                    ? priorMemory.status === 'active'
                      ? ('store' as const)
                      : ('ask' as const)
                    : ('reject' as const),
                  ...(priorMemory ? { memoryId: priorMemory.id } : {}),
                }
              : {}),
          };
        };
        const byKey = await tx.oloObservation.findUnique({
          where: {
            userId_idempotencyKey: { userId: device.userId, idempotencyKey: key },
          },
        });
        if (byKey) return replay(byKey);
        const byId = await tx.oloObservation.findUnique({
          where: { id: observation.id },
        });
        if (byId) return replay(byId);
        const bySequence = await tx.oloObservation.findFirst({
          where: { deviceId: device.deviceId, sequence },
          select: { id: true },
        });
        if (bySequence) {
          throw new ConflictException(
            'Observation sequence already used by a different observation.',
          );
        }
        const deviceRow = await tx.oloDevice.findUniqueOrThrow({
          where: { id: device.deviceId },
          select: { lastObservationSequence: true },
        });
        const lastSequence = Math.max(deviceRow.lastObservationSequence, sequence);
        const gapDetected = sequence > deviceRow.lastObservationSequence + 1;
        const outOfOrder = sequence <= deviceRow.lastObservationSequence;
        // Memory candidates are adjudicated BEFORE the observation
        // row is written, and the stored payload never carries the
        // candidate body: a rejected (restricted / hard-blocked /
        // paused / full) fact must not persist in the observation
        // table or leak into the context view, and a stored/pending
        // fact already lives in the memory table — duplicating its
        // body here would create a second, ungoverned copy. The
        // payload hash still covers the original submission, so
        // idempotent replay detection is unchanged.
        const memoryOutcome = observation.kind === MEMORY_CANDIDATE_KIND
          ? await this.adjudicateMemoryCandidate(tx, device, observation)
          : undefined;
        const storedPayload = memoryOutcome
          ? {
              type: observation.payload.type ?? 'note',
              memoryDecision: memoryOutcome.adjudication.decision,
              memoryReason: memoryOutcome.adjudication.reason,
              ...(memoryOutcome.memory
                ? { memoryId: memoryOutcome.memory.id }
                : {}),
            }
          : observation.payload;
        await tx.oloObservation.create({
          data: {
            id: observation.id,
            userId: device.userId,
            deviceId: device.deviceId,
            subjectId: observation.subjectId,
            bodyId: observation.source.bodyId,
            kind: observation.kind,
            payload: storedPayload,
            sourceProvider: observation.source.provider,
            sourceRef: observation.source.sourceRef,
            observedAt: new Date(observation.observedAt),
            receivedAt: new Date(observation.receivedAt),
            serverReceivedAt: now,
            validUntil: observation.validUntil
              ? new Date(observation.validUntil)
              : null,
            confidence: observation.confidence,
            sensitivity: observation.sensitivity,
            permissionScope: observation.permissionScope,
            schemaVersion: observation.schemaVersion,
            sequence,
            idempotencyKey: key,
            payloadHash,
          },
        });
        if (lastSequence !== deviceRow.lastObservationSequence) {
          await tx.oloDevice.update({
            where: { id: device.deviceId },
            data: { lastObservationSequence: lastSequence },
          });
        }
        await this.audit?.record(
          {
            actorUserId: device.userId,
            action: OLO_OBSERVATION_INGESTED_ACTION,
            spaceId,
            inputJson: {
              observationId: observation.id,
              deviceId: device.deviceId,
              subjectId: observation.subjectId,
              bodyId: observation.source.bodyId,
              kind: observation.kind,
              sequence,
              gapDetected,
              outOfOrder,
              sensitivity: observation.sensitivity,
              permissionScope: observation.permissionScope,
            },
            authorization: 'olo-device',
          },
          tx,
        );
        const suggestionCount = await this.evaluate(tx, device, now, lastSequence);
        return {
          observationId: observation.id,
          created: true,
          sequence,
          lastSequence,
          gapDetected,
          outOfOrder,
          suggestionCount,
          ...(memoryOutcome
            ? {
                memoryDecision: memoryOutcome.adjudication.decision,
                ...(memoryOutcome.memory
                  ? { memoryId: memoryOutcome.memory.id }
                  : {}),
              }
            : {}),
        };
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        // Concurrent replay raced the unique indexes; the caller
        // retries and lands on the idempotent replay path.
        throw new ConflictException(
          'Observation ingest conflicted with a concurrent request; retry.',
        );
      }
      throw error;
    }
  }

  /**
   * Adjudicate one device memory candidate inside the ingest
   * transaction: observation, memory row and adjudication audit
   * commit or roll back together. Device candidates are life-domain
   * by construction; sensitivity and confidence come from the
   * observation contract, never from payload claims.
   */
  private async adjudicateMemoryCandidate(
    tx: Prisma.TransactionClient,
    device: AuthenticatedOloDevice,
    observation: {
      id: string;
      payload: Record<string, string>;
      confidence: number;
      sensitivity: string;
    },
  ) {
    const payload = observation.payload;
    return adjudicateAndSaveMemory(
      tx as unknown as PrismaClient,
      device.userId,
      {
        content: payload.content ?? '',
        type: payload.type,
        tags: payload.tags
          ? payload.tags.split(',').map((tag) => tag.trim()).filter(Boolean)
          : undefined,
        sensitiveTopic: payload.sensitiveTopic === 'true',
        source: 'olo',
        domain: 'olo',
        visibility: 'life',
        sensitivity: observation.sensitivity as never,
        confidence: observation.confidence,
        // A device payload claim of explicitness is unverified and
        // never trusted: explicitness is a server-side verdict.
        // The candidate adjudicates as automatic write-back and
        // pends when confirmation is required.
        explicitUserRequest: false,
        sourceRef: observation.id,
      },
    );
  }

  /**
   * Read-only unified-memory snapshot for a registered device: the
   * cache source. Active life-domain rows only; pending candidates
   * are counted so the device can prompt the owner, never shipped
   * as recallable facts.
   */
  async memorySnapshot(
    device: AuthenticatedOloDevice,
    now: Date = new Date(),
  ): Promise<MemorySnapshotContract> {
    // Paused memory ships nothing: an empty snapshot makes the
    // device clear its cache instead of recalling stale facts
    // offline while the owner has memory off.
    if (!(await memoryGloballyEnabled(this.prisma, device.userId))) {
      return { items: [], pendingCount: 0, generatedAt: now.toISOString() };
    }
    const [memories, pendingCount] = await Promise.all([
      listMemories(this.prisma, device.userId, 'olo'),
      this.prisma.lifeMemory.count({
        where: {
          spaceId: SpaceService.lifeSpaceIdFor(device.userId),
          visibility: 'life',
          status: 'pending',
        },
      }),
    ]);
    return {
      items: memories.map((memory) => ({
        id: memory.id,
        content: memory.content,
        type: memory.type as MemorySnapshotContract['items'][number]['type'],
        tags: memory.tags,
        source: (memory.source ?? 'chat') as MemorySnapshotContract['items'][number]['source'],
        visibility: 'life' as const,
        sensitivity: (memory.sensitivity ?? 'personal') as MemorySnapshotContract['items'][number]['sensitivity'],
        confidence: memory.confidence ?? 1,
        createdAt: memory.createdAt.toISOString(),
        updatedAt: memory.updatedAt.toISOString(),
      })),
      pendingCount,
      generatedAt: now.toISOString(),
    };
  }

  /** Evaluate the subject's current view and persist suggestions. */
  private async evaluate(
    tx: Prisma.TransactionClient,
    device: AuthenticatedOloDevice,
    now: Date,
    revision: number,
  ): Promise<number> {
    const rows = await tx.oloObservation.findMany({
      where: {
        userId: device.userId,
        subjectId: device.subjectId,
        // Memory candidates are adjudication traffic, not perception
        // evidence: they never enter the context view.
        kind: { not: MEMORY_CANDIDATE_KIND },
        OR: [{ validUntil: null }, { validUntil: { gt: now } }],
      },
      orderBy: [{ observedAt: 'desc' }, { id: 'desc' }],
      take: MAX_CONTEXT_OBSERVATIONS,
    });
    const observations: ContextObservation[] = rows.map((row) => ({
      id: row.id,
      subjectId: row.subjectId,
      kind: row.kind,
      payload: (row.payload ?? {}) as Record<string, string>,
      observedAt: row.observedAt,
      validUntil: row.validUntil,
      confidence: row.confidence,
      sensitivity: row.sensitivity as ContextObservation['sensitivity'],
      permissionScope: row.permissionScope,
    }));
    const view = assembleContextView(device.subjectId, revision, observations, now);
    const engine = new ProactiveDecisionEngine();
    const recent = await tx.oloProactiveNotification.findMany({
      where: {
        userId: device.userId,
        subjectId: device.subjectId,
        proposedAt: { gt: new Date(now.getTime() - PROACTIVE_COOLDOWN_MS) },
      },
      orderBy: [{ proposedAt: 'desc' }],
      select: { eventKey: true, proposedAt: true },
    });
    for (const row of recent) {
      engine.seedCooldown(device.subjectId, row.eventKey, row.proposedAt);
    }
    const suggestions = engine.evaluate(view, now);
    const priceTier = priceTierAt(now);
    for (const suggestion of suggestions) {
      const notification = await tx.oloProactiveNotification.create({
        data: {
          userId: device.userId,
          subjectId: suggestion.subjectId,
          eventKey: suggestion.eventKey,
          kind: suggestion.kind,
          message: suggestion.message,
          observationId: suggestion.observationId,
          status: 'pending',
          proposedAt: suggestion.proposedAt,
          priceTier,
          evaluationMode: 'rules',
          modelCostUsd: 0,
        },
      });
      await this.audit?.record(
        {
          actorUserId: device.userId,
          action: OLO_PROACTIVE_SUGGESTED_ACTION,
          spaceId: SpaceService.lifeSpaceIdFor(device.userId),
          inputJson: {
            notificationId: notification.id,
            eventKey: suggestion.eventKey,
            kind: suggestion.kind,
            observationId: suggestion.observationId,
            priceTier,
            evaluationMode: 'rules',
            modelCostUsd: 0,
          },
          authorization: 'olo-device',
        },
        tx,
      );
    }
    return suggestions.length;
  }

  async listNotifications(
    userId: string,
    options: { status?: string; limit?: number } = {},
  ): Promise<ProactiveNotificationListContract> {
    let status: ProactiveNotificationStatusContract | undefined;
    if (options.status !== undefined) {
      const parsed = proactiveNotificationStatusSchema.safeParse(options.status);
      if (!parsed.success) throw new BadRequestException('通知状态无效。');
      status = parsed.data;
    }
    const limit =
      options.limit === undefined || Number.isNaN(options.limit)
        ? 50
        : Math.min(100, Math.max(1, Math.floor(options.limit)));
    const [rows, unreadCount] = await Promise.all([
      this.prisma.oloProactiveNotification.findMany({
        where: { userId, ...(status ? { status } : {}) },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: limit,
      }),
      this.prisma.oloProactiveNotification.count({
        where: { userId, status: 'pending' },
      }),
    ]);
    return {
      items: rows.map(toNotificationContract),
      unreadCount,
      emptyMessage: rows.length === 0 ? '暂无主动建议' : null,
    };
  }

  async updateNotificationStatus(
    userId: string,
    notificationId: string,
    value: unknown,
    now: Date = new Date(),
  ): Promise<ProactiveNotificationContract> {
    const parsed = proactiveNotificationStatusUpdateSchema.safeParse(value);
    if (!parsed.success) throw new BadRequestException('通知状态无效。');
    const target = parsed.data.status;
    const row = await this.prisma.oloProactiveNotification.findFirst({
      where: { id: notificationId, userId },
    });
    if (!row) throw new NotFoundException('通知不存在。');
    const from = row.status as ProactiveNotificationStatusContract;
    if (from === target) return toNotificationContract(row);
    if (!TRANSITIONS[from].includes(target)) {
      throw new ConflictException('该建议已处理，不能再变更状态。');
    }
    const action =
      target === 'read'
        ? OLO_NOTIFICATION_READ_ACTION
        : target === 'acted'
          ? OLO_NOTIFICATION_ACTED_ACTION
          : OLO_NOTIFICATION_DISMISSED_ACTION;
    const timestampField =
      target === 'read' ? 'readAt' : target === 'acted' ? 'actedAt' : 'dismissedAt';
    return this.prisma.$transaction(async (tx) => {
      const result = await tx.oloProactiveNotification.updateMany({
        where: { id: notificationId, userId, status: from },
        data: { status: target, [timestampField]: now },
      });
      if (result.count !== 1) {
        const current = await tx.oloProactiveNotification.findFirst({
          where: { id: notificationId, userId },
        });
        if (current && current.status === target) {
          return toNotificationContract(current);
        }
        throw new ConflictException('该建议已处理，不能再变更状态。');
      }
      const updated = await tx.oloProactiveNotification.findUniqueOrThrow({
        where: { id: notificationId },
      });
      await this.audit?.record(
        {
          actorUserId: userId,
          action,
          spaceId: SpaceService.lifeSpaceIdFor(userId),
          inputJson: {
            notificationId,
            eventKey: row.eventKey,
            from,
            to: target,
          },
          authorization: 'user',
        },
        tx,
      );
      return toNotificationContract(updated);
    });
  }

  private async recordRejection(
    device: AuthenticatedOloDevice,
    detail: Record<string, unknown>,
  ): Promise<void> {
    if (!this.audit) return;
    const spaceId = SpaceService.lifeSpaceIdFor(device.userId);
    const space = await this.prisma.space.findUnique({
      where: { id: spaceId },
      select: { id: true },
    });
    if (!space) return;
    await this.audit.record({
      actorUserId: device.userId,
      action: OLO_OBSERVATION_REJECTED_ACTION,
      spaceId,
      inputJson: detail,
      authorization: 'olo-device',
    });
  }
}
