import { Module } from '@nestjs/common';
import { MCPModule } from '../mcp/mcp.module';
import { ExtensionsController } from './extensions.controller';
import { ExtensionsService } from './extensions.service';
import { OAuthDiscoveryService } from './oauth-discovery.service';

@Module({
  imports: [MCPModule],
  controllers: [ExtensionsController],
  providers: [ExtensionsService, OAuthDiscoveryService],
  exports: [ExtensionsService],
})
export class ExtensionsModule {}
