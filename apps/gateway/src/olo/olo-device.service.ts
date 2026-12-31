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
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  deviceRegistrationSchema,
  deviceRevocationSchema,
  type DeviceContract,
  type DeviceCredentialContract,
  type OloAgentTurn,
} from '@ocean/contracts';
import { AuditService } from '../audit/audit.service';
import { SpaceService } from '../space/space.service';

export const OLO_DEVICE_REGISTERED_ACTION = 'olo.device.registered';
export const OLO_DEVICE_ROTATED_ACTION = 'olo.device.credential_rotated';
export const OLO_DEVICE_REVOKED_ACTION = 'olo.device.revoked';
export const OLO_DEVICE_DEREGISTERED_ACTION = 'olo.device.deregistered';
export const OLO_DEVICE_REJECTED_ACTION = 'olo.device.rejected';

export interface AuthenticatedOloDevice {
  deviceId: string;
  userId: string;
  workId: string;
  subjectId: string;
  bodyId: string;
}

type DeviceRow = {
  id: string;
  userId: string;
  subjectId: string;
  bodyId: string;
  name: string | null;
  platform: string | null;
  credentialHash: string;
  credentialVersion: number;
  status: string;
  revokedAt: Date | null;
  deregisteredAt: Date | null;
  lastSeenAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

function hashCredential(credential: string): string {
  return createHash('sha256').update(credential).digest('hex');
}

function issueCredential(): { credential: string; credentialHash: string } {
  const credential = `ocean_olo_${randomBytes(32).toString('hex')}`;
  return { credential, credentialHash: hashCredential(credential) };
}

function toContract(device: DeviceRow): DeviceContract {
  return {
    id: device.id,
    subjectId: device.subjectId,
    bodyId: device.bodyId,
    name: device.name,
    platform: device.platform,
    status: device.status as DeviceContract['status'],
    credentialVersion: device.credentialVersion,
    lastSeenAt: device.lastSeenAt?.toISOString() ?? null,
    revokedAt: device.revokedAt?.toISOString() ?? null,
    deregisteredAt: device.deregisteredAt?.toISOString() ?? null,
    createdAt: device.createdAt.toISOString(),
    updatedAt: device.updatedAt.toISOString(),
  };
}

/**
 * Registered device identity. A device row binds one user, one subject
 * and one body; only the credential hash is stored and the plaintext
 * credential is returned exactly once, at registration or rotation.
 *
 * Audit attribution: registration, rotation, revocation, deregistration
 * and rejections of a known device are recorded against the owner's
 * Life Space. A credential that matches no device row has no owner to
 * attribute to, so it is rejected without an audit row rather than
 * fabricating one.
 */
@Injectable()
export class OloDeviceService {
  constructor(
    @Inject('PRISMA_CLIENT') private readonly prisma: PrismaClient,
    private readonly spaceService: SpaceService,
    @Optional() private readonly audit?: AuditService,
  ) {}

  async list(userId: string): Promise<DeviceContract[]> {
    const devices = await this.prisma.oloDevice.findMany({
      where: { userId, status: { not: 'deregistered' } },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    return devices.map(toContract);
  }

  async register(userId: string, value: unknown): Promise<DeviceCredentialContract> {
    const parsed = deviceRegistrationSchema.safeParse(value);
    if (!parsed.success) {
      throw new BadRequestException('Invalid device registration.');
    }
    const input = parsed.data;
    const space = await this.spaceService.ensureLifeSpace(userId);
    const issued = issueCredential();
    try {
      const device = await this.prisma.$transaction(async (tx) => {
        const existing = await tx.oloDevice.findUnique({
          where: { bodyId: input.bodyId },
        });
        if (existing && existing.userId !== userId) {
          throw new ConflictException('Device is already registered to another user.');
        }
        if (existing && existing.subjectId !== input.subjectId) {
          throw new ConflictException('Device is already bound to a different subject.');
        }
        if (existing && existing.status === 'active') {
          throw new ConflictException('Device is already registered; rotate its credential instead.');
        }
        const row = existing
          ? await tx.oloDevice.update({
              where: { id: existing.id },
              data: {
                name: input.name ?? existing.name,
                platform: input.platform ?? existing.platform,
                credentialHash: issued.credentialHash,
                credentialVersion: existing.credentialVersion + 1,
                status: 'active',
                revokedAt: null,
                deregisteredAt: null,
              },
            })
          : await tx.oloDevice.create({
              data: {
                userId,
                subjectId: input.subjectId,
                bodyId: input.bodyId,
                name: input.name ?? null,
                platform: input.platform ?? null,
                credentialHash: issued.credentialHash,
              },
            });
        await this.audit?.record({
          actorUserId: userId,
          action: OLO_DEVICE_REGISTERED_ACTION,
          spaceId: space.id,
          inputJson: {
            deviceId: row.id, subjectId: row.subjectId, bodyId: row.bodyId,
            credentialVersion: row.credentialVersion, reactivated: Boolean(existing),
          },
          authorization: 'device-registration',
        }, tx);
        return row;
      });
      return { device: toContract(device), credential: issued.credential };
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictException('Device is already registered.');
      }
      throw error;
    }
  }

  async rotate(userId: string, deviceId: string): Promise<DeviceCredentialContract> {
    const device = await this.requireOwned(userId, deviceId);
    if (device.status !== 'active') {
      throw new ConflictException('Only an active device credential can be rotated; register the device again.');
    }
    const issued = issueCredential();
    const updated = await this.prisma.$transaction(async (tx) => {
      const result = await tx.oloDevice.updateMany({
        where: { id: device.id, userId, status: 'active', credentialVersion: device.credentialVersion },
        data: {
          credentialHash: issued.credentialHash,
          credentialVersion: device.credentialVersion + 1,
        },
      });
      if (result.count !== 1) {
        throw new ConflictException('Device credential changed concurrently; retry rotation.');
      }
      const row = await tx.oloDevice.findUniqueOrThrow({ where: { id: device.id } });
      await this.audit?.record({
        actorUserId: userId,
        action: OLO_DEVICE_ROTATED_ACTION,
        spaceId: SpaceService.lifeSpaceIdFor(userId),
        inputJson: {
          deviceId: row.id, subjectId: row.subjectId, bodyId: row.bodyId,
          credentialVersion: row.credentialVersion,
        },
        authorization: 'device-registration',
      }, tx);
      return row;
    });
    return { device: toContract(updated), credential: issued.credential };
  }

  async revoke(userId: string, deviceId: string, value: unknown): Promise<DeviceContract> {
    const parsed = deviceRevocationSchema.safeParse(value ?? {});
    if (!parsed.success) throw new BadRequestException('Invalid device revocation.');
    const device = await this.requireOwned(userId, deviceId);
    if (device.status !== 'active') {
      throw new ConflictException('Device is not active.');
    }
    const updated = await this.prisma.$transaction(async (tx) => {
      const result = await tx.oloDevice.updateMany({
        where: { id: device.id, userId, status: 'active' },
        data: { status: 'revoked', revokedAt: new Date() },
      });
      if (result.count !== 1) throw new ConflictException('Device is not active.');
      const row = await tx.oloDevice.findUniqueOrThrow({ where: { id: device.id } });
      await this.audit?.record({
        actorUserId: userId,
        action: OLO_DEVICE_REVOKED_ACTION,
        spaceId: SpaceService.lifeSpaceIdFor(userId),
        inputJson: {
          deviceId: row.id, subjectId: row.subjectId, bodyId: row.bodyId,
          reason: parsed.data.reason ?? null,
        },
        authorization: 'device-registration',
      }, tx);
      return row;
    });
    return toContract(updated);
  }

  async deregister(userId: string, deviceId: string): Promise<DeviceContract> {
    const device = await this.requireOwned(userId, deviceId);
    if (device.status === 'deregistered') {
      throw new ConflictException('Device is already deregistered.');
    }
    const updated = await this.prisma.$transaction(async (tx) => {
      const result = await tx.oloDevice.updateMany({
        where: { id: device.id, userId, status: { not: 'deregistered' } },
        data: { status: 'deregistered', deregisteredAt: new Date() },
      });
      if (result.count !== 1) throw new ConflictException('Device is already deregistered.');
      const row = await tx.oloDevice.findUniqueOrThrow({ where: { id: device.id } });
      await this.audit?.record({
        actorUserId: userId,
        action: OLO_DEVICE_DEREGISTERED_ACTION,
        spaceId: SpaceService.lifeSpaceIdFor(userId),
        inputJson: { deviceId: row.id, subjectId: row.subjectId, bodyId: row.bodyId },
        authorization: 'device-registration',
      }, tx);
      return row;
    });
    return toContract(updated);
  }

  /**
   * Authenticate a device credential. Unknown credentials and known but
   * revoked/deregistered devices are both rejected; only the known
   * device can be attributed in audit.
   */
  async authenticate(credential: string): Promise<AuthenticatedOloDevice | null> {
    if (!/^ocean_olo_[0-9a-f]{64}$/.test(credential)) return null;
    const credentialHash = hashCredential(credential);
    const device = await this.prisma.oloDevice.findUnique({
      where: { credentialHash },
      include: { user: { select: { id: true, workId: true } } },
    });
    if (!device) return null;
    const expected = Buffer.from(device.credentialHash, 'hex');
    const supplied = Buffer.from(credentialHash, 'hex');
    if (expected.length !== supplied.length || !timingSafeEqual(expected, supplied)) {
      return null;
    }
    if (device.status !== 'active') {
      await this.recordRejection(device.userId, {
        deviceId: device.id, subjectId: device.subjectId, bodyId: device.bodyId,
        reason: device.status,
      });
      return null;
    }
    await this.prisma.oloDevice.update({
      where: { id: device.id },
      data: { lastSeenAt: new Date() },
    });
    return {
      deviceId: device.id,
      userId: device.user.id,
      workId: device.user.workId,
      subjectId: device.subjectId,
      bodyId: device.bodyId,
    };
  }

  /**
   * A turn is authorized only by the registered device credential bound
   * to the turn's subject and body. Ordinary user credentials do not
   * substitute for a device registration.
   */
  async authorizeTurn(
    requestUser: { dbId?: string; id?: string; authType?: string; oloDevice?: AuthenticatedOloDevice } | undefined,
    turn: OloAgentTurn,
  ): Promise<{ deviceId: string; spaceId: string }> {
    const userId = requestUser?.dbId ?? requestUser?.id;
    const device = requestUser?.oloDevice;
    if (!userId || requestUser?.authType !== 'olo-device' || !device || device.userId !== userId) {
      if (userId) {
        await this.recordRejection(userId, {
          subjectId: turn.subjectId, bodyId: turn.sourceBodyId,
          reason: 'not_device_credential',
        });
      }
      throw new ForbiddenException('Device is not registered for this turn.');
    }
    if (device.subjectId !== turn.subjectId || device.bodyId !== turn.sourceBodyId) {
      await this.recordRejection(userId, {
        deviceId: device.deviceId, subjectId: turn.subjectId, bodyId: turn.sourceBodyId,
        reason: 'identity_mismatch',
      });
      throw new ForbiddenException('Device identity does not match this turn.');
    }
    return { deviceId: device.deviceId, spaceId: SpaceService.lifeSpaceIdFor(userId) };
  }

  private async requireOwned(userId: string, deviceId: string): Promise<DeviceRow> {
    const device = await this.prisma.oloDevice.findFirst({
      where: { id: deviceId, userId },
    });
    if (!device) throw new NotFoundException('Device not found.');
    return device;
  }

  private async recordRejection(
    userId: string,
    detail: Record<string, unknown>,
  ): Promise<void> {
    if (!this.audit) return;
    const spaceId = SpaceService.lifeSpaceIdFor(userId);
    const space = await this.prisma.space.findUnique({
      where: { id: spaceId },
      select: { id: true },
    });
    if (!space) return;
    await this.audit.record({
      actorUserId: userId,
      action: OLO_DEVICE_REJECTED_ACTION,
      spaceId,
      inputJson: detail,
      authorization: 'device-registration',
    });
  }
}
