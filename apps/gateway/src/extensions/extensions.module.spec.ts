import { Test } from '@nestjs/testing';
import { MCPOAuthService } from '../mcp/mcp-oauth.service';
import { ExtensionsController } from './extensions.controller';
import { ExtensionsService } from './extensions.service';
import { OAuthDiscoveryService } from './oauth-discovery.service';

/**
 * Boot regression: providers must resolve through Nest DI, not only
 * via direct construction in unit tests. A function-typed constructor
 * parameter (even with a default) is read as a provider token and
 * crashes Gateway startup while unit tests stay green.
 */
describe('Extensions providers DI resolution', () => {
  it('instantiates controller and services through Nest', async () => {
    const module = await Test.createTestingModule({
      controllers: [ExtensionsController],
      providers: [
        ExtensionsService,
        OAuthDiscoveryService,
        { provide: 'PRISMA_CLIENT', useValue: {} },
        { provide: MCPOAuthService, useValue: {} },
      ],
    }).compile();

    expect(module.get(OAuthDiscoveryService)).toBeInstanceOf(
      OAuthDiscoveryService,
    );
    expect(module.get(ExtensionsService)).toBeInstanceOf(ExtensionsService);
    expect(module.get(ExtensionsController)).toBeInstanceOf(
      ExtensionsController,
    );
    await module.close();
  });
});
