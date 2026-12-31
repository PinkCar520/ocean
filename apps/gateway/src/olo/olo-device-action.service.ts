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
  deviceActionReceiptReportSchema,
  localDeviceActionReceiptSchema,
  type DeviceActionContract,
  type DeviceActionStatusContract,
} from '@ocean/contracts';
import { AuditService } from '../audit/audit.service';
import { SpaceService } from '../space/space.service';
import type { AuthenticatedOloDevice } from './olo-device.service';
import { LIFE_PERMISSION_PROFILE } from './olo-life-policy';

export const OLO_DEVICE_ACTION_DISPATCHED_ACTION = 'olo.device_action.dispatched';
export const OLO_DEVICE_ACTION_RECEIPT_ACTION = 'olo.device_action.receipt';
export const OLO_DEVICE_ACTION_LOCAL_RECEIPT_ACTION = 'olo.device_action.local_receipt';
export const OLO_DEVICE_ACTION_EXPIRED_ACTION = 'olo.device_action.expired';

/** Prepared actions stay claimable for a day; after that they expire
 * instead of executing stale intent on a device that comes back. */
export const DEVICE_ACTION_TTL_MS = 24 * 60 * 60 * 1000;

const RESERVED_RECORD_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** Reject reserved keys in device-supplied records before schema
 * parsing (which may silently drop them), so evidence/arguments can
 * never carry prototype-pollution keys into stored JSON. */
function hasReservedRecordKey(body: unknown, fields: string[]): boolean {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return false;
  return fields.some((field) => {
    const record = (body as Record<string, unknown>)[field];
    return !!record && typeof record === 'object' && !Array.isArray(record)
      && Object.keys(record).some(key => RESERVED_RECORD_KEYS.has(key));
  });
}

type ActionRow = {
  id: string;
  userId: string;
  deviceId: string;
  subjectId: string;
  bodyId: string;
  runId: string | null;
  toolCallId: string | null;
  toolName: string;
  capability: string;
  origin: string;
  status: string;
  arguments: unknown;
  providerRef: string | null;
  evidence: unknown;
  summary: string;
  localConfirmation: string | null;
  payloadHash: string;
  expiresAt: Date | null;
  verifiedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

const STATUS_RANK: Record<string, number> = {
  prepared: 0,
  submitted: 1,
  accepted: 2,
  completed: 3,
  verified: 4,
};

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.entries(value as Record<string, unknown>)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

function payloadHash(value: unknown): string {
  return createHash('sha256').update(canonical(value)).digest('hex');
}

function stringRecord(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
  );
}

function toContract(row: ActionRow): DeviceActionContract {
  return {
    id: row.id,
    capability: row.capability,
    toolName: row.toolName,
    origin: row.origin as DeviceActionContract['origin'],
    status: row.status as DeviceActionStatusContract,
    arguments: stringRecord(row.arguments),
    runId: row.runId,
    toolCallId: row.toolCallId,
    providerRef: row.providerRef,
    summary: row.summary,
    evidence: stringRecord(row.evidence),
    ...(row.localConfirmation
      ? { localConfirmation: row.localConfirmation as DeviceActionContract['localConfirmation'] }
      : {}),
    expiresAt: row.expiresAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** Forward-only receipt transitions. Rejected and verified are
 * terminal; outcome_unknown may still resolve when the device
 * learns the real outcome; expired accepts late facts. */
export function canTransitionDeviceAction(from: string, to: string): boolean {
  if (from === to) return true;
  if (from === 'verified' || from === 'rejected') return false;
  if (to === 'rejected' || to === 'outcome_unknown') return true;
  if (from === 'outcome_unknown' || from === 'expired') {
    return to in STATUS_RANK && to !== 'prepared';
  }
  return (STATUS_RANK[to] ?? -1) > (STATUS_RANK[from] ?? -1);
}

export interface DispatchDeviceActionInput {
  runId: string;
  userId: string;
  toolCallId: string;
  toolName: string;
  capability: string;
  arguments: Record<string, string>;
}

/**
 * Device actions (docs/specs/olo-device.md). Server-origin actions exist only
 * because the shared permission chain allowed a device tool call in
 * a durable Run; dispatch persists the action for the turn's
 * registered device and returns immediately as prepared/unverified.
 * The device claims it, executes locally, verifies by read-back and
 * reports receipts, each written back against the Run in audit.
 * Local-origin receipts are facts about device-initiated actions:
 * recorded for audit, never consulted as authorization.
 */
@Injectable()
export class OloDeviceActionService {
  constructor(
    @Inject('PRISMA_CLIENT') private readonly prisma: PrismaClient,
    @Optional() private readonly audit?: AuditService,
  ) {}

  async dispatch(input: DispatchDeviceActionInput): Promise<DeviceActionContract> {
    const run = await this.prisma.agentRun.findUnique({
      where: { id: input.runId },
      select: { userId: true, spaceId: true, spaceType: true, status: true, metadata: true },
    });
    const metadata = run?.metadata as {
      productProfile?: unknown;
      lifePermissionProfile?: unknown;
      oloTurn?: { subjectId?: unknown; sourceBodyId?: unknown };
    } | null;
    if (!run || run.userId !== input.userId || run.spaceType !== 'life'
      || metadata?.productProfile !== 'olo'
      || metadata?.lifePermissionProfile !== LIFE_PERMISSION_PROFILE
      || typeof metadata.oloTurn?.subjectId !== 'string'
      || typeof metadata.oloTurn?.sourceBodyId !== 'string') {
      throw new ForbiddenException('Device actions require a life-scene device turn.');
    }
    if (run.status !== 'running') {
      throw new ConflictException('Device actions require a running Run.');
    }
    const device = await this.prisma.oloDevice.findUnique({
      where: { bodyId: metadata.oloTurn.sourceBodyId },
    });
    if (!device || device.userId !== input.userId
      || device.subjectId !== metadata.oloTurn.subjectId
      || device.status !== 'active') {
      throw new ForbiddenException('The turn device is not registered and active.');
    }
    const id = `act_${createHash('sha256')
      .update(JSON.stringify([input.runId, input.toolCallId])).digest('hex')}`;
    const hash = payloadHash({
      toolName: input.toolName,
      capability: input.capability,
      arguments: input.arguments,
      deviceId: device.id,
    });
    const expiresAt = new Date(Date.now() + DEVICE_ACTION_TTL_MS);
    try {
      const row = await this.prisma.$transaction(async (tx) => {
        const existing = await tx.oloDeviceAction.findUnique({ where: { id } });
        if (existing) {
          if (existing.payloadHash !== hash || existing.runId !== input.runId
            || existing.toolCallId !== input.toolCallId) {
            throw new ConflictException('Device action identity conflicts with an earlier call.');
          }
          return existing as ActionRow;
        }
        const created = await tx.oloDeviceAction.create({
          data: {
            id,
            userId: input.userId,
            deviceId: device.id,
            subjectId: device.subjectId,
            bodyId: device.bodyId,
            runId: input.runId,
            toolCallId: input.toolCallId,
            toolName: input.toolName,
            capability: input.capability,
            origin: 'server',
            status: 'prepared',
            arguments: input.arguments,
            payloadHash: hash,
            expiresAt,
          },
        });
        await this.audit?.record({
          actorUserId: input.userId,
          action: OLO_DEVICE_ACTION_DISPATCHED_ACTION,
          spaceId: run.spaceId,
          runId: input.runId,
          toolName: input.toolName,
          inputJson: {
            actionId: id,
            capability: input.capability,
            origin: 'server',
            status: 'prepared',
            deviceId: device.id,
            bodyId: device.bodyId,
            expiresAt: expiresAt.toISOString(),
          },
          authorization: 'permission-chain',
        }, tx);
        return created as ActionRow;
      });
      return toContract(row);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        const winner = await this.prisma.oloDeviceAction.findUnique({ where: { id } });
        if (winner && winner.payloadHash === hash) return toContract(winner as ActionRow);
        throw new ConflictException('Device action identity conflicts with an earlier call.');
      }
      throw error;
    }
  }

  /** Claimable actions for the authenticated device, oldest first.
   * Expired prepared actions are swept to expired with audit so a
   * stale intent never executes when the device returns. */
  async listForDevice(device: AuthenticatedOloDevice): Promise<DeviceActionContract[]> {
    const now = new Date();
    const stale = await this.prisma.oloDeviceAction.findMany({
      where: {
        deviceId: device.deviceId,
        origin: 'server',
        status: 'prepared',
        expiresAt: { lt: now },
      },
      take: 100,
    });
    for (const row of stale) {
      await this.prisma.$transaction(async (tx) => {
        const updated = await tx.oloDeviceAction.updateMany({
          where: { id: row.id, status: 'prepared' },
          data: { status: 'expired' },
        });
        if (updated.count !== 1) return;
        await this.audit?.record({
          actorUserId: row.userId,
          action: OLO_DEVICE_ACTION_EXPIRED_ACTION,
          spaceId: SpaceService.lifeSpaceIdFor(row.userId),
          runId: row.runId,
          toolName: row.toolName,
          inputJson: {
            actionId: row.id, capability: row.capability, origin: row.origin,
            status: 'expired', previousStatus: 'prepared',
          },
          authorization: 'receipt-only',
        }, tx);
      });
    }
    const rows = await this.prisma.oloDeviceAction.findMany({
      where: { deviceId: device.deviceId, origin: 'server', status: 'prepared' },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: 50,
    });
    return rows.map(row => toContract(row as ActionRow));
  }

  async reportReceipt(
    device: AuthenticatedOloDevice,
    actionId: string,
    body: unknown,
  ): Promise<DeviceActionContract> {
    if (hasReservedRecordKey(body, ['evidence'])) {
      throw new BadRequestException('Invalid device action receipt.');
    }
    const parsed = deviceActionReceiptReportSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException('Invalid device action receipt.');
    const report = parsed.data;
    return this.prisma.$transaction(async (tx) => {
      const row = await tx.oloDeviceAction.findUnique({ where: { id: actionId } }) as ActionRow | null;
      if (!row || row.deviceId !== device.deviceId || row.userId !== device.userId) {
        throw new NotFoundException('Device action not found.');
      }
      if (row.origin !== 'server') {
        throw new ConflictException('Local receipts are reported as local receipts.');
      }
      const mergedEvidence = new Map(Object.entries(stringRecord(row.evidence)));
      for (const [key, value] of Object.entries(report.evidence)) {
        if (mergedEvidence.has(key) && mergedEvidence.get(key) !== value) {
          throw new ConflictException('Receipt evidence conflicts with an earlier report.');
        }
        mergedEvidence.set(key, value);
      }
      const evidence = Object.fromEntries(mergedEvidence);
      const providerRef = report.providerRef ?? row.providerRef;
      if (row.providerRef && report.providerRef && row.providerRef !== report.providerRef) {
        throw new ConflictException('Receipt provider reference conflicts with an earlier report.');
      }
      const localConfirmation = report.localConfirmation ?? row.localConfirmation;
      if (row.localConfirmation && report.localConfirmation
        && row.localConfirmation !== report.localConfirmation) {
        throw new ConflictException('Local confirmation report conflicts with an earlier report.');
      }
      const summary = report.summary || row.summary;
      if (row.status === report.status
        && providerRef === row.providerRef
        && summary === row.summary
        && localConfirmation === row.localConfirmation
        && canonical(evidence) === canonical(stringRecord(row.evidence))) {
        return toContract(row); // idempotent replay
      }
      if (!canTransitionDeviceAction(row.status, report.status)) {
        throw new ConflictException(
          `Invalid device action transition: ${row.status} -> ${report.status}`,
        );
      }
      const late = row.status === 'expired';
      const updated = await tx.oloDeviceAction.updateMany({
        where: { id: row.id, status: row.status },
        data: {
          status: report.status,
          providerRef,
          evidence,
          summary,
          localConfirmation,
          ...(report.status === 'verified' ? { verifiedAt: new Date() } : {}),
        },
      });
      if (updated.count !== 1) {
        throw new ConflictException('Device action changed concurrently; retry the receipt.');
      }
      await this.audit?.record({
        actorUserId: row.userId,
        action: OLO_DEVICE_ACTION_RECEIPT_ACTION,
        spaceId: SpaceService.lifeSpaceIdFor(row.userId),
        runId: row.runId,
        toolName: row.toolName,
        inputJson: {
          actionId: row.id,
          capability: row.capability,
          origin: row.origin,
          status: report.status,
          previousStatus: row.status,
          providerRef,
          evidenceKeys: Object.keys(evidence).sort(),
          localConfirmation,
          late,
        },
        authorization: 'receipt-only',
      }, tx);
      const fresh = await tx.oloDeviceAction.findUniqueOrThrow({ where: { id: row.id } });
      return toContract(fresh as ActionRow);
    });
  }

  /** Receipt for a device-local action. Creates an audit record
   * only; the reported local confirmation is stored as a fact and
   * never consulted by server permission decisions. */
  async reportLocalReceipt(
    device: AuthenticatedOloDevice,
    body: unknown,
  ): Promise<DeviceActionContract> {
    if (hasReservedRecordKey(body, ['arguments', 'evidence'])) {
      throw new BadRequestException('Invalid local device action receipt.');
    }
    const parsed = localDeviceActionReceiptSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException('Invalid local device action receipt.');
    const receipt = parsed.data;
    const hash = payloadHash({
      capability: receipt.capability,
      toolName: receipt.toolName,
      arguments: receipt.arguments,
      status: receipt.status,
      providerRef: receipt.providerRef ?? null,
      evidence: receipt.evidence,
      summary: receipt.summary,
      localConfirmation: receipt.localConfirmation,
      deviceId: device.deviceId,
    });
    try {
      return await this.prisma.$transaction(async (tx) => {
        const existing = await tx.oloDeviceAction.findUnique({
          where: { id: receipt.id },
        }) as ActionRow | null;
        if (existing) {
          if (existing.deviceId !== device.deviceId || existing.payloadHash !== hash) {
            throw new ConflictException('Local receipt identity conflicts with an earlier report.');
          }
          return toContract(existing);
        }
        const created = await tx.oloDeviceAction.create({
          data: {
            id: receipt.id,
            userId: device.userId,
            deviceId: device.deviceId,
            subjectId: device.subjectId,
            bodyId: device.bodyId,
            toolName: receipt.toolName,
            capability: receipt.capability,
            origin: 'local',
            status: receipt.status,
            arguments: receipt.arguments,
            providerRef: receipt.providerRef ?? null,
            evidence: receipt.evidence,
            summary: receipt.summary,
            localConfirmation: receipt.localConfirmation,
            payloadHash: hash,
            ...(receipt.status === 'verified' ? { verifiedAt: new Date() } : {}),
          },
        });
        await this.audit?.record({
          actorUserId: device.userId,
          action: OLO_DEVICE_ACTION_LOCAL_RECEIPT_ACTION,
          spaceId: SpaceService.lifeSpaceIdFor(device.userId),
          toolName: receipt.toolName,
          inputJson: {
            actionId: receipt.id,
            capability: receipt.capability,
            origin: 'local',
            status: receipt.status,
            providerRef: receipt.providerRef ?? null,
            evidenceKeys: Object.keys(receipt.evidence).sort(),
            localConfirmation: receipt.localConfirmation,
          },
          authorization: 'receipt-only',
        }, tx);
        return toContract(created as ActionRow);
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        const winner = await this.prisma.oloDeviceAction.findUnique({
          where: { id: receipt.id },
        }) as ActionRow | null;
        if (winner && winner.deviceId === device.deviceId && winner.payloadHash === hash) {
          return toContract(winner);
        }
        throw new ConflictException('Local receipt identity conflicts with an earlier report.');
      }
      throw error;
    }
  }

  async getForUser(userId: string, actionId: string): Promise<DeviceActionContract> {
    const row = await this.prisma.oloDeviceAction.findFirst({
      where: { id: actionId, userId },
    }) as ActionRow | null;
    if (!row) throw new NotFoundException('Device action not found.');
    return toContract(row);
  }

  async listForRun(userId: string, runId: string): Promise<DeviceActionContract[]> {
    const rows = await this.prisma.oloDeviceAction.findMany({
      where: { userId, runId },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: 100,
    });
    return rows.map(row => toContract(row as ActionRow));
  }
}
