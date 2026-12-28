import { Injectable, Inject } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { AuthService } from './auth.service';

@Injectable()
export class UserService {
  async hasLoginSession(id: string, userId: string) {
    return !!(await this.prisma.loginSession.findFirst({
      where: { id, userId, expiresAt: { gt: new Date() } },
      select: { id: true },
    }));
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

    const existing = await this.prisma.user.findUnique({
      where: { workId },
      include: { preferences: true },
    });
    if (existing) {
      // Returning SSO user: sync the display name only. Granting here
      // would resurrect memberships an admin revoked.
      if (name && name !== existing.name) {
        return this.prisma.user.update({
          where: { workId },
          data: { name, updatedAt: new Date() },
          include: { preferences: true },
        });
      }
      return existing;
    }

    // First SSO login creates the account: user + preferences + seed
    // memberships atomically, granted exactly once.
    return this.prisma.$transaction(async (tx) => {
      const user = await tx.user.create({
        data: {
          workId,
          name: name || workId,
          preferences: {
            create: {
              defaultModel: 'deepseek-v3',
              language: 'zh-CN',
            },
          },
        },
        include: { preferences: true },
      });
      await AuthService.grantSeedSpaceMemberships(tx, user.id);
      return user;
    });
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
