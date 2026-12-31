import { ForbiddenException } from '@nestjs/common';
import { SsoAuthGuard } from './sso.guard';

function context(request: Record<string, unknown>) {
  return {
    getHandler: () => undefined,
    getClass: () => undefined,
    switchToHttp: () => ({ getRequest: () => request }),
  } as never;
}

function guard(authenticate: jest.Mock) {
  return new SsoAuthGuard(
    { getAllAndOverride: () => false } as never,
    { verify: jest.fn() } as never,
    { getUserFullProfile: jest.fn() } as never,
    { findUserByApiKey: jest.fn() } as never,
    { authenticate } as never,
  );
}

const credential = `ocean_olo_${'a'.repeat(64)}`;
const device = {
  deviceId: 'device-1', userId: 'user-1', workId: 'work-1',
  subjectId: 'person_1', bodyId: 'iphone_1',
};

describe('SsoAuthGuard device credentials', () => {
  it('authenticates a registered device for the turn endpoint only', async () => {
    const request: any = {
      headers: { authorization: `Bearer ${credential}` },
      method: 'POST', url: '/api/runs/olo',
    };
    await expect(guard(jest.fn().mockResolvedValue(device)).canActivate(context(request)))
      .resolves.toBe(true);
    expect(request.user).toMatchObject({
      dbId: 'user-1', authType: 'olo-device', oloDevice: device,
    });
  });

  it('authenticates a registered device for observation ingest', async () => {
    const request: any = {
      headers: { authorization: `Bearer ${credential}` },
      method: 'POST', url: '/api/olo/observations',
    };
    await expect(guard(jest.fn().mockResolvedValue(device)).canActivate(context(request)))
      .resolves.toBe(true);
    expect(request.user).toMatchObject({ authType: 'olo-device', oloDevice: device });
  });

  it('authenticates a registered device for the memory snapshot', async () => {
    const request: any = {
      headers: { authorization: `Bearer ${credential}` },
      method: 'GET', url: '/api/olo/memories',
    };
    await expect(guard(jest.fn().mockResolvedValue(device)).canActivate(context(request)))
      .resolves.toBe(true);
    expect(request.user).toMatchObject({ authType: 'olo-device', oloDevice: device });
  });

  it('forbids unknown, revoked or deregistered devices with 403', async () => {
    const request = {
      headers: { authorization: `Bearer ${credential}` },
      method: 'POST', url: '/api/runs/olo',
    };
    await expect(guard(jest.fn().mockResolvedValue(null)).canActivate(context(request)))
      .rejects.toBeInstanceOf(ForbiddenException);
  });

  it('forbids device credentials on every other route', async () => {
    for (const [method, url] of [
      ['GET', '/api/olo/devices'],
      ['POST', '/api/runs'],
      ['POST', '/api/olo/devices/register'],
      ['GET', '/api/olo/notifications'],
      ['POST', '/api/olo/notifications/note-1/status'],
      ['GET', '/api/olo/observations'],
      ['POST', '/api/olo/memories'],
      ['GET', '/api/life/memories'],
    ]) {
      const request = { headers: { authorization: `Bearer ${credential}` }, method, url };
      await expect(guard(jest.fn().mockResolvedValue(device)).canActivate(context(request)))
        .rejects.toBeInstanceOf(ForbiddenException);
    }
  });
});
