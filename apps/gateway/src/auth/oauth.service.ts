import { ConflictException, Inject, Injectable } from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';
import { createHash, randomBytes } from 'node:crypto';

const CODE_EXPIRY_MS = 5 * 60 * 1000;

type AuthorizationProof = { requestId: string; redirectUri: string; codeChallenge: string };

@Injectable()
export class OAuthService {
  constructor(@Inject('PRISMA_CLIENT') private readonly prisma: PrismaClient) {}

  async generateAuthCode(userId: string, workId: string, proof: AuthorizationProof): Promise<string> {
    const code = randomBytes(32).toString('hex');
    try {
      await this.prisma.authCode.create({
        data: {
          code, userId, workId,
          requestId: proof.requestId,
          redirectUri: proof.redirectUri,
          codeChallenge: proof.codeChallenge,
          expiresAt: new Date(Date.now() + CODE_EXPIRY_MS),
        },
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictException('This authorization has already been completed. Start a new CLI login.');
      }
      throw error;
    }
    return code;
  }

  async exchangeCodeForApiKey(code: string, name: string, redirectUri: string, codeChallenge: string) {
    return this.prisma.$transaction(async (db) => {
      const claimed = await db.authCode.updateManyAndReturn({
        where: { code, redirectUri, codeChallenge, consumed: false, expiresAt: { gt: new Date() } },
        data: { consumed: true },
        select: { userId: true, workId: true },
      });
      if (claimed.length !== 1) return null;
      const [user] = claimed;
      const key = 'ocean_sk_' + randomBytes(32).toString('hex');
      await db.apiKey.create({
        data: {
          userId: user.userId,
          key: createHash('sha256').update(key).digest('hex'),
          name,
          permissions: ['read', 'write', 'execute'],
        },
      });
      return { key, workId: user.workId };
    });
  }
}
