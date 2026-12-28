import { JwtService } from '@nestjs/jwt';
import { AuthService } from './auth.service';
import type { PrismaClient } from '@prisma/client';

describe('login device sessions', () => {
  const prisma = {
    membership: { upsert: jest.fn(), create: jest.fn() },
    user: { findFirst: jest.fn(), create: jest.fn() },
    $transaction: jest.fn(async (fn: (tx: unknown) => unknown) => fn(prisma)),
    loginSession: {
      create: jest.fn(),
      findMany: jest.fn(),
      deleteMany: jest.fn(),
    },
  };
  const jwt = new JwtService({ secret: 'test-signing-key' });
  const service = new AuthService(prisma as unknown as PrismaClient, jwt);

  beforeEach(() => jest.clearAllMocks());

  it('records separate devices and ends only the presented session', async () => {
    const user = { id: 'user-1', workId: 'work-1' };
    const first = await service.login(user, 'Desktop');
    const second = await service.login(user, 'Browser');
    const firstSession = jwt.verify(first.access_token);
    const secondSession = jwt.verify(second.access_token);

    expect(firstSession.jti).not.toBe(secondSession.jti);
    // Login grants nothing: a revoked membership must not resurrect.
    expect(prisma.membership.upsert).not.toHaveBeenCalled();
    expect(prisma.membership.create).not.toHaveBeenCalled();
    expect(prisma.loginSession.create).toHaveBeenCalledWith({
      data: {
        id: firstSession.jti,
        userId: user.id,
        userAgent: 'Desktop',
        location: undefined,
        expiresAt: expect.any(Date),
      },
    });
    await service.endLoginSession(first.access_token);
    expect(prisma.loginSession.deleteMany).toHaveBeenCalledTimes(1);
    expect(prisma.loginSession.deleteMany).toHaveBeenCalledWith({
      where: { id: firstSession.jti, userId: user.id },
    });
  });

  it('register grants seed memberships exactly once, inside one transaction', async () => {
    prisma.user.findFirst.mockResolvedValue(null);
    prisma.user.create.mockResolvedValue({
      id: 'user-9',
      workId: 'WB-1234',
      email: 'a@example.com',
      name: 'a',
      avatar: null,
    });
    await service.register('a@example.com', 'secret-password');
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(prisma.membership.create).toHaveBeenCalledTimes(2);
    expect(prisma.membership.create).toHaveBeenCalledWith({
      data: { spaceId: 'work', userId: 'user-9', role: 'owner', status: 'active' },
    });
    expect(prisma.membership.create).toHaveBeenCalledWith({
      data: { spaceId: 'code', userId: 'user-9', role: 'owner', status: 'active' },
    });
    expect(prisma.membership.upsert).not.toHaveBeenCalled();
  });

  it('scopes remote device sign-out to the authenticated account', async () => {
    await service.revokeLoginSession('user-1', 'target-session');
    expect(prisma.loginSession.deleteMany).toHaveBeenCalledWith({
      where: { id: 'target-session', userId: 'user-1' },
    });
  });

  it('lists only currently valid sessions for the signed-in user', async () => {
    await service.listLoginSessions('user-1');
    expect(prisma.loginSession.findMany).toHaveBeenCalledWith({
      where: { userId: 'user-1', expiresAt: { gt: expect.any(Date) } },
      orderBy: { createdAt: 'desc' },
      select: { id: true, userAgent: true, location: true, createdAt: true, lastActiveAt: true },
    });
  });
});
