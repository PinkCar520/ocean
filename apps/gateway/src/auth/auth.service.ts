import {
  Injectable,
  Inject,
  UnauthorizedException,
  ConflictException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { PrismaClient } from '@prisma/client';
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

  /** Seed spaces every account belongs to (migration seeds the spaces and
   * backfilled only users existing then; later accounts must be granted
   * here or space-guarded routes such as GET /api/code/repositories 403). */
  private async ensureSeedSpaceMemberships(userId: string) {
    for (const spaceId of ['work', 'code']) {
      await this.prisma.membership.upsert({
        where: { spaceId_userId: { spaceId, userId } },
        create: { spaceId, userId, role: 'owner' },
        update: {},
      });
    }
  }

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

    const user = await this.prisma.user.create({
      data: {
        email,
        workId,
        name: name || email.split('@')[0],
        password: hashedPassword,
        preferences: {
          create: {
            defaultModel: 'deepseek-v3',
            language: 'zh-CN',
          },
        },
      },
    });

    await this.ensureSeedSpaceMemberships(user.id);

    return this.login(user, userAgent, ip);
  }

  /**
   * 登录验证
   */
  async login(user: any, userAgent?: string, ip?: string) {
    // Accounts created before a seed space existed (or before this grant)
    // heal on login instead of staying locked out of space-guarded routes.
    await this.ensureSeedSpaceMemberships(user.id);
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
