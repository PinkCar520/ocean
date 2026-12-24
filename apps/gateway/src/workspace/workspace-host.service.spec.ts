import { ConflictException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { WorkspaceHostService } from './workspace-host.service';

const registration = {
  hostId: '00000000-0000-4000-8000-000000000001',
  name: 'Ocean Desktop',
  platform: 'darwin',
};

describe('WorkspaceHostService', () => {
  it('issues a one-time credential and stores only its hash', async () => {
    const workspaceHost = {
      findUnique: jest.fn().mockResolvedValue(null),
      create: jest.fn(({ data }) => Promise.resolve({ id: 'host-record', ...data, createdAt: new Date(0) })),
    };
    const service = new WorkspaceHostService({ workspaceHost } as never);

    const result = await service.register('user-1', registration);

    expect(result.credential).toMatch(/^ocean_wh_[0-9a-f]{64}$/);
    expect(workspaceHost.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: 'user-1',
        hostId: registration.hostId,
        credentialHash: createHash('sha256').update(result.credential).digest('hex'),
      }),
    });
    expect(workspaceHost.create.mock.calls[0][0].data).not.toHaveProperty('credential');
  });

  it('rotates credentials only for the existing owner', async () => {
    const workspaceHost = {
      findUnique: jest.fn().mockResolvedValue({
        id: 'host-record',
        userId: 'user-1',
        hostId: registration.hostId,
        platform: 'darwin',
      }),
      update: jest.fn(({ data }) => Promise.resolve({
        id: 'host-record',
        ...registration,
        ...data,
        createdAt: new Date(0),
      })),
    };
    const service = new WorkspaceHostService({ workspaceHost } as never);

    const result = await service.register('user-1', registration);

    expect(workspaceHost.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'host-record' },
      data: expect.objectContaining({ revokedAt: null }),
    }));
    expect(result.credential).toMatch(/^ocean_wh_[0-9a-f]{64}$/);
  });

  it('does not allow another account to take over a Host identity', async () => {
    const workspaceHost = {
      findUnique: jest.fn().mockResolvedValue({
        id: 'host-record',
        userId: 'user-1',
        hostId: registration.hostId,
      }),
      update: jest.fn(),
    };
    const service = new WorkspaceHostService({ workspaceHost } as never);

    await expect(service.register('user-2', registration)).rejects.toBeInstanceOf(ConflictException);
    expect(workspaceHost.update).not.toHaveBeenCalled();
  });

  it('authenticates active credentials and rejects revoked or incorrect credentials', async () => {
    const credential = `ocean_wh_${'a'.repeat(64)}`;
    const host = {
      id: 'host-record',
      hostId: registration.hostId,
      platform: 'darwin',
      credentialHash: createHash('sha256').update(credential).digest('hex'),
      revokedAt: null,
      user: { id: 'user-1', workId: 'ocean-user' },
    };
    const workspaceHost = {
      findUnique: jest.fn().mockResolvedValue(host),
      update: jest.fn().mockResolvedValue({}),
    };
    const service = new WorkspaceHostService({ workspaceHost } as never);

    await expect(service.authenticate(registration.hostId, credential)).resolves.toEqual({
      userId: 'user-1',
      workId: 'ocean-user',
      hostId: registration.hostId,
      platform: 'darwin',
      credentialHash: createHash('sha256').update(credential).digest('hex'),
    });
    await expect(service.authenticate(registration.hostId, `ocean_wh_${'b'.repeat(64)}`)).resolves.toBeNull();
    workspaceHost.findUnique.mockResolvedValue({ ...host, revokedAt: new Date() });
    await expect(service.authenticate(registration.hostId, credential)).resolves.toBeNull();
    expect(workspaceHost.update).toHaveBeenCalledTimes(1);
  });

  it('lists own non-revoked hosts with live online state', async () => {
    const workspaceHost = {
      findMany: jest.fn().mockResolvedValue([
        { hostId: 'host-a', name: 'MacBook', platform: 'darwin', lastSeenAt: null },
        { hostId: 'host-b', name: 'ThinkPad', platform: 'win32', lastSeenAt: new Date(0) },
      ]),
    };
    const service = new WorkspaceHostService({ workspaceHost } as never);
    service.markOnline('host-a');

    await expect(service.list('user-1')).resolves.toEqual([
      { hostId: 'host-a', name: 'MacBook', platform: 'darwin', lastSeenAt: null, online: true },
      { hostId: 'host-b', name: 'ThinkPad', platform: 'win32', lastSeenAt: new Date(0), online: false },
    ]);
    expect(workspaceHost.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { userId: 'user-1', revokedAt: null },
    }));

    service.markOffline('host-a');
    await expect(service.list('user-1')).resolves.toEqual([
      expect.objectContaining({ hostId: 'host-a', online: false }),
      expect.objectContaining({ hostId: 'host-b', online: false }),
    ]);
  });

  it('renames only the owner’s active host, name verbatim', async () => {
    const workspaceHost = {
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    };
    const service = new WorkspaceHostService({ workspaceHost } as never);

    await expect(
      service.rename('user-1', {
        hostId: registration.hostId,
        name: "John's MacBook Air",
      }),
    ).resolves.toEqual({
      hostId: registration.hostId,
      name: "John's MacBook Air",
    });
    expect(workspaceHost.updateMany).toHaveBeenCalledWith({
      where: { userId: 'user-1', hostId: registration.hostId, revokedAt: null },
      data: { name: "John's MacBook Air" },
    });

    workspaceHost.updateMany.mockResolvedValue({ count: 0 });
    await expect(
      service.rename('user-2', {
        hostId: registration.hostId,
        name: "John's MacBook Air",
      }),
    ).rejects.toBeInstanceOf(ConflictException);
  });
});
