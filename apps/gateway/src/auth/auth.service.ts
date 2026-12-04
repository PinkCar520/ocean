import {
  Injectable,
  Inject,
  UnauthorizedException,
  ConflictException,
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Prisma, PrismaClient } from '@prisma/client';
import * as bcrypt from 'bcrypt';
import { randomUUID } from 'node:crypto';
import { OCEAN_SESSION_MAX_AGE_MS } from './auth-cookie';
import { resolveLoginLocation } from './login-location';

@Injectable()
export class AuthService {
  constructor(
    @Inject('PRISMA_CLIENT') private prisma: PrismaClient,
    private jwtService: JwtService,
  ) {}

  /**
   * 注册新用户
   */
  async register(email: string, password: string, name?: string, userAgent?: string, ip?: string) {
    const existingUser = await this.prisma.user.findFirst({
      where: {
        OR: [{ email }, { workId: email }],
      },
    });

    if (existingUser) {
      throw new ConflictException('User already exists with this email or ID.');
    }

    const hashedPassword = await bcrypt.hash(password, 10);
    const workId = `WB-${Math.floor(1000 + Math.random() * 9000)}`;
    const displayName = name || email.split('@')[0];

    const user = await this.prisma.user.create({
      data: {
        email,
        workId,
        name: displayName,
        password: hashedPassword,
        organizationMemberships: {
          create: {
            role: 'OWNER',
            organization: {
              create: { name: displayName, kind: 'PERSONAL' },
            },
          },
        },
        preferences: {
          create: {
            defaultModel: 'deepseek-v3',
            language: 'zh-CN',
          },
        },
      },
    });

    // Phase 5：新用户自动成为默认 Work Space owner（迁移种子只回填迁移时已存在用户）
    await this.prisma.membership.upsert({
      where: { spaceId_userId: { spaceId: 'work', userId: user.id } },
      create: { spaceId: 'work', userId: user.id, role: 'owner' },
      update: {},
    });

    return this.login(user, userAgent, ip);
  }

  /**
   * 登录验证
   */
  async login(user: any, userAgent?: string, ip?: string) {
    const sessionId = randomUUID();
    const payload = {
      jti: sessionId,
      sub: user.id,
      workId: user.workId,
      email: user.email,
      name: user.name,
    };

    const location = await resolveLoginLocation(ip);
    const token = this.jwtService.sign(payload);
    await this.prisma.loginSession.create({
      data: {
        id: sessionId,
        userId: user.id,
        userAgent: userAgent?.slice(0, 512),
        location,
        expiresAt: new Date(Date.now() + OCEAN_SESSION_MAX_AGE_MS),
      },
    });

    return {
      access_token: token,
      user: {
        id: user.id,
        workId: user.workId,
        email: user.email,
        name: user.name,
        avatar: user.avatar,
      },
    };
  }

  listOrganizations(userId: string) {
    return this.prisma.organizationMembership.findMany({
      where: { userId },
      select: {
        role: true,
        employeeId: true,
        organization: { select: { id: true, name: true, kind: true } },
      },
      orderBy: { organizationId: 'asc' },
    });
  }

  async switchOrganization(userId: string, sessionId: string, organizationId: string) {
    const replacementId = randomUUID();
    return this.prisma.$transaction(async (tx) => {
      const membership = await tx.organizationMembership.findUnique({
        where: { organizationId_userId: { organizationId, userId } },
        select: {
          role: true,
          organization: { select: { id: true, name: true, kind: true } },
          user: { select: { workId: true, name: true, email: true } },
        },
      });
      if (!membership) throw new ForbiddenException('Organization membership required.');

      const where = { id: sessionId, userId, expiresAt: { gt: new Date() } };
      const previous = await tx.loginSession.findFirst({ where });
      const consumed = previous && (await tx.loginSession.deleteMany({ where })).count === 1;
      if (!consumed) throw new UnauthorizedException('Login session has ended.');

      await tx.loginSession.create({
        data: {
          id: replacementId,
          userId,
          organizationId,
          userAgent: previous.userAgent,
          location: previous.location,
          expiresAt: previous.expiresAt,
        },
      });

      return {
        access_token: this.jwtService.sign({
          jti: replacementId,
          sub: userId,
          ...membership.user,
          organizationId,
        }),
        organization: membership.organization,
        role: membership.role,
      };
    });
  }

  async createEnterpriseOrganization(userId: string, name: unknown) {
    if (typeof name !== 'string' || !name.trim() || name.trim().length > 120) {
      throw new BadRequestException('An organization name of 1 to 120 characters is required.');
    }
    return this.prisma.organization.create({
      data: {
        name: name.trim(),
        kind: 'ENTERPRISE',
        memberships: { create: { userId, role: 'OWNER' } },
      },
      select: { id: true, name: true, kind: true },
    });
  }

  listOrganizationInvitations(userId: string) {
    return this.prisma.organizationInvitation.findMany({
      where: { userId, expiresAt: { gt: new Date() } },
      select: {
        expiresAt: true,
        organization: { select: { id: true, name: true } },
      },
    });
  }

  async inviteOrganizationMember(actorId: string, organizationId: string, userId: string) {
    return this.prisma.$transaction(async (tx) => {
      const actor = await tx.organizationMembership.findFirst({
        where: {
          organizationId,
          userId: actorId,
          role: { in: ['OWNER', 'ADMIN'] },
          organization: { kind: 'ENTERPRISE' },
        },
        select: { userId: true },
      });
      if (!actor) throw new ForbiddenException('Enterprise organization administrator required.');

      const target = await tx.user.findUnique({
        where: { id: userId },
        select: { id: true, organizationMemberships: { where: { organizationId }, select: { userId: true } } },
      });
      if (!target) throw new NotFoundException('User not found.');
      if (target.organizationMemberships.length) throw new ConflictException('User is already a member.');

      const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
      return tx.organizationInvitation.upsert({
        where: { organizationId_userId: { organizationId, userId } },
        create: { organizationId, userId, expiresAt },
        update: { expiresAt },
        select: { organizationId: true, userId: true, expiresAt: true },
      });
    });
  }

  async acceptOrganizationInvitation(userId: string, organizationId: string) {
    return this.prisma.$transaction(async (tx) => {
      const claimed = await tx.organizationInvitation.deleteMany({
        where: { organizationId, userId, expiresAt: { gt: new Date() } },
      });
      if (!claimed.count) throw new NotFoundException('Active invitation not found.');

      return tx.organizationMembership.upsert({
        where: { organizationId_userId: { organizationId, userId } },
        create: { organizationId, userId, role: 'MEMBER' },
        update: {},
        select: { organizationId: true, role: true },
      });
    });
  }

  async bindEnterpriseSsoIdentity(
    actorId: string,
    organizationId: string,
    userId: string,
    issuer: string,
    subject: string,
  ) {
    const actor = await this.prisma.organizationMembership.findFirst({
      where: {
        organizationId, userId: actorId, role: 'OWNER',
        organization: { kind: 'ENTERPRISE' },
      },
      select: { userId: true },
    });
    if (!actor) throw new ForbiddenException('Enterprise organization owner required.');
    try {
      const result = await this.prisma.organizationMembership.updateMany({
        where: { organizationId, userId },
        data: { ssoIssuer: issuer, ssoSubject: subject },
      });
      if (!result.count) throw new NotFoundException('Organization member not found.');
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictException('This external identity is already bound in the organization.');
      }
      throw error;
    }
  }

  async removeOrganizationMember(actorId: string, organizationId: string, userId: string) {
    await this.prisma.$transaction(async (tx) => {
      const actor = await tx.organizationMembership.findFirst({
        where: { organizationId, userId: actorId, organization: { kind: 'ENTERPRISE' } },
        select: { role: true },
      });
      if (actor?.role !== 'OWNER' && actor?.role !== 'ADMIN') {
        throw new ForbiddenException('Enterprise organization administrator required.');
      }

      const removed = await tx.organizationMembership.deleteMany({
        where: {
          organizationId,
          userId,
          role: { in: actor.role === 'OWNER' ? ['ADMIN', 'MEMBER'] : ['MEMBER'] },
        },
      });
      if (!removed.count) throw new NotFoundException('Removable organization member not found.');

      await tx.organizationInvitation.deleteMany({ where: { organizationId, userId } });
      await tx.loginSession.deleteMany({ where: { organizationId, userId } });
      await tx.apiKey.updateMany({ where: { organizationId, userId }, data: { revoked: true } });
    });
  }

  listLoginSessions(userId: string) {
    return this.prisma.loginSession.findMany({
      where: { userId, expiresAt: { gt: new Date() } },
      orderBy: { createdAt: 'desc' },
      select: { id: true, userAgent: true, location: true, createdAt: true, lastActiveAt: true },
    });
  }

  async revokeLoginSession(userId: string, sessionId: string) {
    await this.prisma.loginSession.deleteMany({ where: { id: sessionId, userId } });
  }

  async endLoginSession(token?: string) {
    if (!token) return;

    let payload: { jti?: string; sub: string };
    try {
      payload = this.jwtService.verify(token);
    } catch {
      return;
    }
    if (payload.jti) {
      await this.revokeLoginSession(payload.sub, payload.jti);
    }
  }

  /**
   * 验证用户凭证 (用于登录)
   */
  async validateUser(identifier: string, pass: string): Promise<any> {
    const user = await this.prisma.user.findFirst({
      where: {
        OR: [{ email: identifier }, { workId: identifier }],
      },
    });

    if (user && user.password && (await bcrypt.compare(pass, user.password))) {
      const { password, ...result } = user;
      return result;
    }
    return null;
  }
}
