jest.mock('ai', () => ({ tool: jest.fn((definition: any) => definition), jsonSchema: jest.fn((schema: any) => schema) }));
import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { MCPResourcesController } from './mcp-resources.controller';
import { IS_PUBLIC_KEY } from '../auth/sso.guard';

function makeController(managerOverrides: Record<string, unknown> = {}) {
  const manager = {
    readAppResource: jest.fn(async () => ({
      uri: 'ui://counter',
      mimeType: 'text/html;profile=mcp-app',
      text: '<html></html>',
    })),
    callAppTool: jest.fn(async () => ({
      content: [{ type: 'text', text: 'ok' }],
      structuredContent: { count: 1 },
    })),
    ...managerOverrides,
  };
  const controller = new MCPResourcesController(manager as any, {} as any);
  return { controller, manager };
}

describe('MCP Apps controller endpoints', () => {
  it('are not Public: app resource/tool-call require authentication', () => {
    expect(Reflect.getMetadata(IS_PUBLIC_KEY, MCPResourcesController.prototype.readAppResource))
      .toBeUndefined();
    expect(Reflect.getMetadata(IS_PUBLIC_KEY, MCPResourcesController.prototype.callAppTool))
      .toBeUndefined();
  });

  it('reads an app resource through the manager', async () => {
    const { controller, manager } = makeController();
    await expect(controller.readAppResource('counter', 'ui://counter')).resolves.toEqual({
      success: true,
      data: {
        uri: 'ui://counter',
        mimeType: 'text/html;profile=mcp-app',
        text: '<html></html>',
      },
    });
    expect(manager.readAppResource).toHaveBeenCalledWith('counter', 'ui://counter');
  });

  it('rejects missing params and non-ui URIs before hitting the manager', async () => {
    const { controller, manager } = makeController();
    await expect(controller.readAppResource(undefined, 'ui://counter'))
      .rejects.toBeInstanceOf(BadRequestException);
    await expect(controller.readAppResource('counter', 'https://example.com'))
      .rejects.toBeInstanceOf(BadRequestException);
    expect(manager.readAppResource).not.toHaveBeenCalled();
  });

  it('forwards app tool calls with server binding', async () => {
    const { controller, manager } = makeController();
    await expect(
      controller.callAppTool({ serverId: 'counter', name: 'increment', arguments: { by: 1 } }),
    ).resolves.toMatchObject({ success: true, data: { structuredContent: { count: 1 } } });
    expect(manager.callAppTool).toHaveBeenCalledWith('counter', 'increment', { by: 1 });
  });

  it('maps visibility rejection to 403 and unknown tool to 404', async () => {
    const forbidden = makeController({
      callAppTool: jest.fn(async () => {
        throw new Error('MCP tool model_only is not visible to MCP Apps on server counter.');
      }),
    });
    await expect(
      forbidden.controller.callAppTool({ serverId: 'counter', name: 'model_only' }),
    ).rejects.toBeInstanceOf(ForbiddenException);

    const missing = makeController({
      callAppTool: jest.fn(async () => {
        throw new Error('MCP tool not found on this server.');
      }),
    });
    await expect(
      missing.controller.callAppTool({ serverId: 'other', name: 'increment' }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('rejects tool calls without serverId/name', async () => {
    const { controller, manager } = makeController();
    await expect(controller.callAppTool({ name: 'increment' }))
      .rejects.toBeInstanceOf(BadRequestException);
    expect(manager.callAppTool).not.toHaveBeenCalled();
  });
});
