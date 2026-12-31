import { Module } from '@nestjs/common';
import { ProviderConfigController } from './provider-config.controller';
import { ProviderConfigService } from './provider-config.service';

/**
 * Imported by both the gateway and the Worker root modules so each
 * process loads UI-managed provider overrides into its own cache
 * and follows later writes within the refresh interval.
 */
@Module({
  controllers: [ProviderConfigController],
  providers: [ProviderConfigService],
  exports: [ProviderConfigService],
})
export class ProviderConfigModule {}
