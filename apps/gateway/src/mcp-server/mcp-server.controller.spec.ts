import { Reflector } from '@nestjs/core';
import { MCPServerController } from './mcp-server.controller';
import { ProviderConfigController } from '../ai/provider-config.controller';
import { IS_PUBLIC_KEY } from '../auth/sso.guard';

describe('global configuration controllers', () => {
  const reflector = new Reflector();
  const admin = { user: { workId: 'admin', dbId: 'u-admin', authType: 'cookie' } };
  const member = { user: { workId: 'member', dbId: 'u-member', authType: 'cookie' } };
  const prisma = { user: { count: jest.fn(async () => 5) } };

  beforeAll(() => {
    process.env.OCEAN_ADMIN_WORK_IDS = 'admin';
  });
  afterAll(() => {
    delete process.env.OCEAN_ADMIN_WORK_IDS;
  });

  it('no MCP route is public', () => {
    for (const handler of [
      MCPServerController.prototype.getServers,
      MCPServerController.prototype.getServer,
      MCPServerController.prototype.checkHealth,
      MCPServerController.prototype.checkAllHealth,
      MCPServerController.prototype.syncFromConfig,
      MCPServerController.prototype.createServer,
      MCPServerController.prototype.updateServer,
      MCPServerController.prototype.deleteServer,
    ]) {
      expect(reflector.get(IS_PUBLIC_KEY, handler)).toBeUndefined();
    }
  });

  it('members self-manage custom servers; sync and bulk health stay administrator-only', async () => {
    const service = {
      getServers: jest.fn(async () => [{ id: 's1' }]),
      checkHealth: jest.fn(async () => ({ status: 'online' })),
      syncFromConfig: jest.fn(async () => ({ synced: 0 })),
      createServer: jest.fn(async () => ({})),
      updateServer: jest.fn(async () => ({})),
      deleteServer: jest.fn(async () => ({ success: true })),
    };
    const ctrl = new MCPServerController(service as any, prisma as any);
    const list = await ctrl.getServers(member);
    expect(list.canWrite).toBe(true);
    expect(list.canSync).toBe(false);
    await expect(ctrl.createServer(member, {} as any)).resolves.toBeDefined();
    expect(service.createServer).toHaveBeenCalledWith({}, 'u-member');
    await expect(ctrl.updateServer(member, 's1', {} as any))
      .resolves.toBeDefined();
    await expect(ctrl.deleteServer(member, 's1')).resolves.toBeDefined();
    await expect(ctrl.checkHealth(member, 's1')).resolves.toMatchObject({
      data: { status: 'online' },
    });
    await expect(ctrl.checkAllHealth(member)).rejects.toThrow(/Administrator/);
    await expect(ctrl.syncFromConfig(member)).rejects.toThrow(/Administrator/);
    await expect(ctrl.syncFromConfig(admin)).resolves.toBeDefined();
  });

  it('members read redacted providers; only administrators write or test', async () => {
    const service = {
      list: jest.fn(async (options: any) => [
        { providerId: 'openai', baseUrl: options.redact ? null : 'https://x' },
      ]),
      upsert: jest.fn(async () => ({})),
      remove: jest.fn(async () => undefined),
      testConnectivity: jest.fn(async () => ({ ok: true })),
      lastRefreshError: null,
    };
    const ctrl = new ProviderConfigController(service as any, prisma as any);
    const list = await ctrl.list(member);
    expect(list.canWrite).toBe(false);
    expect(list.data[0].baseUrl).toBeNull();
    await expect(ctrl.upsert(member, 'openai', {})).rejects.toThrow(/Administrator/);
    await expect(ctrl.remove(member, 'openai')).rejects.toThrow(/Administrator/);
    await expect(ctrl.test(member, 'openai', {})).rejects.toThrow(/Administrator/);
    await expect(ctrl.upsert(admin, 'openai', {})).resolves.toBeDefined();
  });
});
