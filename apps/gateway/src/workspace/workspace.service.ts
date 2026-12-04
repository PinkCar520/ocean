import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';
import {
  workspaceConfigurationSchema,
  type WorkspaceConfiguration,
} from '@ocean/contracts';

function parseConfiguration(value: unknown): WorkspaceConfiguration {
  const parsed = workspaceConfigurationSchema.safeParse(value);
  if (!parsed.success) {
    throw new BadRequestException(
      `Invalid workspace configuration: ${parsed.error.issues[0]?.message ?? 'invalid data'}`,
    );
  }
  return parsed.data;
}

function toJson(value: unknown): Prisma.InputJsonValue {
  return JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
}

@Injectable()
export class WorkspaceService {
  constructor(@Inject('PRISMA_CLIENT') private readonly prisma: PrismaClient) {}

  async list(userId: string, organizationId: string | null = null) {
    await this.assertOrganizationAccess(userId, organizationId);
    return this.prisma.workspace.findMany({
      where: { userId, organizationId, status: 'active' },
      orderBy: { updatedAt: 'desc' },
    });
  }

  async create(userId: string, value: unknown, organizationId: string | null = null) {
    await this.assertOrganizationAccess(userId, organizationId);
    const configuration = parseConfiguration(value);
    return this.prisma.workspace.create({
      data: {
        userId,
        organizationId,
        ...configuration,
        roots: toJson(configuration.roots),
        cwd: toJson(configuration.cwd),
        worktree: toJson(configuration.worktree),
      },
    });
  }

  async update(
    userId: string,
    id: string,
    expectedRevision: number,
    value: unknown,
    organizationId: string | null = null,
  ) {
    await this.assertOrganizationAccess(userId, organizationId);
    if (!Number.isInteger(expectedRevision) || expectedRevision < 1) {
      throw new BadRequestException('A positive expectedRevision is required');
    }
    const configuration = parseConfiguration(value);
    const rows = await this.prisma.workspace.updateManyAndReturn({
      where: { id, userId, organizationId, status: 'active', revision: expectedRevision },
      data: {
        ...configuration,
        roots: toJson(configuration.roots),
        cwd: toJson(configuration.cwd),
        worktree: toJson(configuration.worktree),
        revision: { increment: 1 },
      },
    });
    if (!rows.length) {
      await this.assertCurrentRevision(userId, id, organizationId);
      throw new ConflictException(
        'Workspace changed since it was loaded; reload before updating',
      );
    }
    return rows[0];
  }

  async archive(userId: string, id: string, organizationId: string | null = null) {
    await this.assertOrganizationAccess(userId, organizationId);
    const result = await this.prisma.workspace.updateMany({
      where: { id, userId, organizationId, status: 'active' },
      data: { status: 'archived', revision: { increment: 1 } },
    });
    if (result.count !== 1) {
      throw new NotFoundException(`Workspace ${id} not found`);
    }
    return { id, status: 'archived' };
  }

  private async assertCurrentRevision(userId: string, id: string, organizationId: string | null) {
    const workspace = await this.prisma.workspace.findFirst({
      where: { id, userId, organizationId, status: 'active' },
      select: { id: true },
    });
    if (!workspace) throw new NotFoundException(`Workspace ${id} not found`);
  }

  private async assertOrganizationAccess(userId: string, organizationId: string | null) {
    if (organizationId === null) return;
    const membership = await this.prisma.organizationMembership.findUnique({
      where: { organizationId_userId: { organizationId, userId } },
      select: { userId: true },
    });
    if (!membership) throw new ForbiddenException('Organization membership required.');
  }
}
