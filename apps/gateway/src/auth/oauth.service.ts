import { Injectable, Inject } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { randomBytes, createHash } from 'crypto';

const CODE_EXPIRY_MS = 5 * 60 * 1000; // 5 minutes

@Injectable()
export class OAuthService {
  constructor(@Inject('PRISMA_CLIENT') private prisma: PrismaClient) {}

  /**
   * Step 1: Generate an authorization code for a logged-in user.
   * Called after user completes login on the web.
   */
  async generateAuthCode(userId: string, workId: string, organizationId: string | null = null): Promise<string> {
    const code = randomBytes(32).toString('hex');
    const expiresAt = new Date(Date.now() + CODE_EXPIRY_MS);

    await this.prisma.authCode.create({
      data: {
        code,
        userId,
        workId,
        organizationId,
        expiresAt,
        consumed: false,
      },
    });

    return code;
  }

  async exchangeCodeForApiKey(code: string, keyName: string) {
    return this.prisma.$transaction(async (tx) => {
      const record = await tx.authCode.findUnique({ where: { code } });
      if (!record) return null;

      const claimed = await tx.authCode.deleteMany({
        where: { id: record.id, consumed: false, expiresAt: { gt: new Date() } },
      });
      if (!claimed.count) return null;

      const { userId, workId, organizationId } = record;
      if (organizationId) {
        const membership = await tx.organizationMembership.findUnique({
          where: { organizationId_userId: { organizationId, userId } },
          select: { userId: true },
        });
        if (!membership) return null;
      }
      const key = 'ocean_sk_' + randomBytes(32).toString('hex');
      await tx.apiKey.create({
        data: {
          userId,
          organizationId,
          key: createHash('sha256').update(key).digest('hex'),
          name: keyName || 'CLI Login',
          permissions: ['read', 'write', 'execute'],
        },
      });
      return { key, workId, organizationId };
    });
  }
}
