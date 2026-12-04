import { Injectable, Inject } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';

@Injectable()
export class UserService {
  findEnterpriseSsoMember(organizationId: string, ssoIssuer: string, ssoSubject: string) {
    return this.prisma.organizationMembership.findFirst({
      where: { organizationId, ssoIssuer, ssoSubject, organization: { kind: 'ENTERPRISE' } },
      select: { role: true, user: { select: { id: true, workId: true, name: true, preferences: true } } },
    });
  }

  async hasLoginSession(id: string, userId: string, organizationId: string | null = null) {
    return !!(await this.prisma.loginSession.findFirst({
      where: { id, userId, organizationId, expiresAt: { gt: new Date() } },
      select: { id: true },
    }));
  }

  getOrganizationMembership(userId: string, organizationId: string) {
    return this.prisma.organizationMembership.findUnique({
      where: { organizationId_userId: { organizationId, userId } },
      select: { role: true },
    });
  }

  async recordLoginActivity(id: string, userId: string) {
    const now = new Date();
    await this.prisma.loginSession.updateMany({
      where: {
        id,
        userId,
        expiresAt: { gt: now },
        lastActiveAt: { lt: new Date(now.getTime() - 60_000) },
      },
      data: { lastActiveAt: now },
    });
  }

  constructor(@Inject('PRISMA_CLIENT') private prisma: PrismaClient) {}

  /**
   * 影子用户同步 (Shadow User Sync)
   * 当用户通过 SSO 登录时，自动在本地数据库维护一个记录
   */
  async syncUserFromSso(workId: string, name?: string) {
    if (!workId || workId === 'Guest') return null;

    const user = await this.prisma.user.upsert({
      where: { workId },
      update: {
        name: name || undefined,
        updatedAt: new Date(),
      },
      create: {
        workId,
        name: name || workId,
        // 初始化默认偏好
        preferences: {
          create: {
            defaultModel: 'deepseek-v3',
            language: 'zh-CN',
          },
        },
      },
      include: {
        preferences: true,
      },
    });

    // Phase 5：SSO 用户同样自动成为默认 Work Space owner（幂等）
    await this.prisma.membership.upsert({
      where: { spaceId_userId: { spaceId: 'work', userId: user.id } },
      create: { spaceId: 'work', userId: user.id, role: 'owner' },
      update: {},
    });

    return user;
  }

  /**
   * 获取用户完整的平台资产（偏好、凭证、会话）
   */
  async getUserFullProfile(workId: string) {
    return this.prisma.user.findUnique({
      where: { workId },
      include: {
        preferences: true,
        credentials: true,
      },
    });
  }
}
