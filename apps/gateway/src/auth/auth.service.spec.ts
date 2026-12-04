import { JwtService } from '@nestjs/jwt';
import { AuthService } from './auth.service';
import type { PrismaClient } from '@prisma/client';

describe('login device sessions', () => {
  const prisma = {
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

describe('organization memberships', () => {
  it('switches one active device and binds its replacement token to the organization', async () => {
    const expiresAt = new Date(Date.now() + 60_000);
    const tx = {
      organizationMembership: {
        findUnique: jest.fn().mockResolvedValue({
          organization: { id: 'org', kind: 'ENTERPRISE' },
          role: 'MEMBER',
          user: { workId: 'work-1' },
        }),
      },
      loginSession: {
        findFirst: jest.fn().mockResolvedValue({ expiresAt, userAgent: 'Browser', location: null }),
        deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
        create: jest.fn(),
      },
    };
    const prisma = { $transaction: (action: (client: typeof tx) => unknown) => action(tx) };
    const jwt = new JwtService({ secret: 'test-signing-key' });
    const service = new AuthService(prisma as unknown as PrismaClient, jwt);

    const result = await service.switchOrganization('user-1', 'old-session', 'org');
    const claims = jwt.verify(result.access_token);
    expect(claims).toMatchObject({ sub: 'user-1', organizationId: 'org' });
    expect(claims.jti).not.toBe('old-session');
    expect(tx.loginSession.deleteMany).toHaveBeenCalledWith({
      where: { id: 'old-session', userId: 'user-1', expiresAt: { gt: expect.any(Date) } },
    });
    expect(tx.loginSession.create).toHaveBeenCalledWith({
      data: { id: claims.jti, userId: 'user-1', organizationId: 'org', expiresAt, userAgent: 'Browser', location: null },
    });

    tx.loginSession.deleteMany.mockResolvedValue({ count: 0 });
    await expect(service.switchOrganization('user-1', 'old-session', 'org')).rejects.toMatchObject({ status: 401 });
    expect(tx.loginSession.create).toHaveBeenCalledTimes(1);
  });

  it('lists organizations through the authenticated user’s memberships', async () => {
    const findMany = jest.fn().mockResolvedValue([]);
    const prisma = { organizationMembership: { findMany } };
    const service = new AuthService(prisma as unknown as PrismaClient, new JwtService());

    await expect(service.listOrganizations('user-1')).resolves.toEqual([]);

    expect(findMany).toHaveBeenCalledWith({
      where: { userId: 'user-1' },
      select: {
        role: true,
        employeeId: true,
        organization: { select: { id: true, name: true, kind: true } },
      },
      orderBy: { organizationId: 'asc' },
    });
  });

  it('rejects an invitation from a non-admin before looking up the target', async () => {
    const tx = {
      organizationMembership: { findFirst: jest.fn().mockResolvedValue(null) },
      user: { findUnique: jest.fn() },
    };
    const prisma = { $transaction: (action: (client: typeof tx) => unknown) => action(tx) };
    const service = new AuthService(prisma as unknown as PrismaClient, new JwtService());

    await expect(service.inviteOrganizationMember('actor', 'org', 'target')).rejects.toMatchObject({ status: 403 });
    expect(tx.organizationMembership.findFirst).toHaveBeenCalledWith({
      where: { organizationId: 'org', userId: 'actor', role: { in: ['OWNER', 'ADMIN'] }, organization: { kind: 'ENTERPRISE' } },
      select: { userId: true },
    });
    expect(tx.user.findUnique).not.toHaveBeenCalled();
  });

  it('creates membership only after claiming an active invitation for the signed-in account', async () => {
    const tx = {
      organizationInvitation: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }) },
      organizationMembership: { upsert: jest.fn() },
    };
    const prisma = { $transaction: (action: (client: typeof tx) => unknown) => action(tx) };
    const service = new AuthService(prisma as unknown as PrismaClient, new JwtService());

    await expect(service.acceptOrganizationInvitation('actor', 'org')).rejects.toMatchObject({ status: 404 });
    expect(tx.organizationInvitation.deleteMany).toHaveBeenCalledWith({
      where: { organizationId: 'org', userId: 'actor', expiresAt: { gt: expect.any(Date) } },
    });
    expect(tx.organizationMembership.upsert).not.toHaveBeenCalled();
  });
});
