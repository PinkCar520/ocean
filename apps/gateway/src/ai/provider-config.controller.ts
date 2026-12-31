import {
  Body,
  Controller,
  Delete,
  Get,
  Inject,
  Optional,
  Param,
  Post,
  Put,
  Req,
} from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import {
  ProviderConfigService,
  type ProviderConfigInput,
} from './provider-config.service';
import {
  isAdministrator,
  requireAdministrator,
} from '../auth/admin';

/**
 * Settings-page provider configuration
 * (docs/specs/settings-configuration.md §1). Global
 * configuration: administrators write, other signed-in users get a
 * redacted read-only view. Responses never contain API keys.
 */
@Controller('api/provider-configs')
export class ProviderConfigController {
  constructor(
    private readonly providers: ProviderConfigService,
    @Optional() @Inject('PRISMA_CLIENT')
    private readonly prisma: PrismaClient | null,
  ) {}

  @Get()
  async list(@Req() request: any) {
    const canWrite = await isAdministrator(request.user, this.prisma);
    return {
      success: true,
      canWrite,
      refreshError: canWrite ? this.providers.lastRefreshError : null,
      data: await this.providers.list({ redact: !canWrite }),
    };
  }

  @Put(':providerId')
  async upsert(
    @Req() request: any,
    @Param('providerId') providerId: string,
    @Body() body: ProviderConfigInput,
  ) {
    await requireAdministrator(request.user, this.prisma);
    return {
      success: true,
      data: await this.providers.upsert(providerId, body ?? {}),
    };
  }

  @Delete(':providerId')
  async remove(@Req() request: any, @Param('providerId') providerId: string) {
    await requireAdministrator(request.user, this.prisma);
    await this.providers.remove(providerId);
    return { success: true };
  }

  /** Test a draft (unsaved) configuration from the form. */
  @Post(':providerId/test')
  async test(
    @Req() request: any,
    @Param('providerId') providerId: string,
    @Body() body: ProviderConfigInput,
  ) {
    await requireAdministrator(request.user, this.prisma);
    return {
      success: true,
      data: await this.providers.testConnectivity(providerId, body ?? {}),
    };
  }
}
