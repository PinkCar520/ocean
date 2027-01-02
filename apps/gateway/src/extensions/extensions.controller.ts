import {
  Body,
  Controller,
  Inject,
  Optional,
  Delete,
  Get,
  Param,
  Post,
  Put,
  Query,
  Req,
  SetMetadata,
  UnauthorizedException,
  BadRequestException,
} from '@nestjs/common';
import { IS_PUBLIC_KEY } from '../auth/sso.guard';
import { isAdministrator } from '../auth/admin';
import { ExtensionsService } from './extensions.service';
import { OAuthDiscoveryService } from './oauth-discovery.service';

@Controller('api/extensions')
export class ExtensionsController {
  constructor(
    private readonly extensions: ExtensionsService,
    private readonly discovery: OAuthDiscoveryService,
    @Optional() @Inject('PRISMA_CLIENT') private readonly prisma?: any,
  ) {}

  private origin(request: any): string {
    if (process.env.OCEAN_PUBLIC_URL) return process.env.OCEAN_PUBLIC_URL;
    const host = String(request.get('host') ?? '');
    if (/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host)) {
      return `${request.protocol}://${host}`;
    }
    throw new BadRequestException(
      'OCEAN_PUBLIC_URL must be configured for OAuth connection.',
    );
  }

  private tier(value: unknown) {
    if (value === undefined) return undefined;
    if (value === 'read' || value === 'write' || value === 'action') return value;
    throw new BadRequestException('Invalid accessTier');
  }

  private principal(request: any): string {
    if (typeof request.user?.dbId !== 'string' || !request.user.dbId) {
      throw new UnauthorizedException();
    }
    return request.user.dbId;
  }

  @Get()
  async list(
    @Req() request: any,
    @Query('q') q?: string,
    @Query('form') form?: string,
    @Query('state') state?: string,
    @Query('category') category?: string,
  ) {
    const data = await this.extensions.list(this.principal(request), {
      q, form, state, category,
    });
    // Custom servers are per-user self-service; only deployment
    // config sync stays administrator-only.
    const canSync = await isAdministrator(request.user, this.prisma);
    return { success: true, data, canWrite: true, canSync };
  }

  /** Client ID metadata document; the URL itself is the client_id. */
  @Get('oauth/client-metadata.json')
  @SetMetadata(IS_PUBLIC_KEY, true)
  clientMetadata(@Req() request: any) {
    const origin = this.origin(request);
    return this.discovery.clientMetadataDocument({
      clientId: `${origin}/api/extensions/oauth/client-metadata.json`,
      redirectUri: `${origin}/api/mcp-oauth/callback`,
    });
  }

  @Get('catalog/status')
  async catalogStatus(@Req() request: any) {
    this.principal(request);
    return { success: true, data: this.extensions.catalogStatus() };
  }

  /** Administrator-triggered community catalog sync. */
  @Post('catalog/sync')
  async syncCatalog(@Req() request: any) {
    this.principal(request);
    if (!await isAdministrator(request.user, this.prisma)) {
      throw new UnauthorizedException(
        'Catalog sync is administrator-only.',
      );
    }
    const report = await this.extensions.syncCatalog(this.principal(request));
    return { success: true, data: report };
  }

  @Get(':key')
  async detail(@Req() request: any, @Param('key') key: string) {
    return {
      success: true,
      data: await this.extensions.detail(this.principal(request), key),
    };
  }

  @Post(':key/connect/token')
  async connectToken(
    @Req() request: any,
    @Param('key') key: string,
    @Body() body: { token: string; accountLabel?: string; accessTier?: any },
  ) {
    return {
      success: true,
      data: await this.extensions.connectWithToken(
        this.principal(request), key,
        { ...body, accessTier: this.tier(body?.accessTier) },
      ),
    };
  }

  @Post(':key/connect/public')
  async connectPublic(
    @Req() request: any,
    @Param('key') key: string,
    @Body() body: { accessTier?: any },
  ) {
    return {
      success: true,
      data: await this.extensions.connectPublic(
        this.principal(request), key,
        { accessTier: this.tier(body?.accessTier) },
      ),
    };
  }

  @Post(':key/connect/oauth')
  async connectOAuth(
    @Req() request: any,
    @Param('key') key: string,
    @Body() body: { accessTier?: any },
  ) {
    const origin = this.origin(request);
    return {
      success: true,
      data: await this.extensions.connectWithOAuth(
        this.principal(request),
        key,
        {
          redirectUri: `${origin}/api/mcp-oauth/callback`,
          clientMetadataUrl:
            `${origin}/api/extensions/oauth/client-metadata.json`,
          accessTier: this.tier(body?.accessTier),
        },
      ),
    };
  }

  @Delete(':key/grant')
  async revoke(@Req() request: any, @Param('key') key: string) {
    return {
      success: true,
      data: await this.extensions.revoke(this.principal(request), key),
    };
  }

  @Put(':key/install')
  async setInstall(
    @Req() request: any,
    @Param('key') key: string,
    @Body() body: { enabled: boolean; installedVersion?: string },
  ) {
    return {
      success: true,
      data: await this.extensions.setInstall(
        this.principal(request), key,
        { enabled: body?.enabled === true, installedVersion: body?.installedVersion },
      ),
    };
  }
}
