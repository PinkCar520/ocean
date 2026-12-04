import {
  Controller,
  Post,
  Get,
  Delete,
  Body,
  Param,
  ParseUUIDPipe,
  BadRequestException,
  ForbiddenException,
  UnauthorizedException,
  Req,
  Headers,
  Ip,
  Res,
  SetMetadata,
} from '@nestjs/common';
import type { Response } from 'express';
import { AuthService } from './auth.service';
import { ApiKeyService, CreateApiKeyDto } from './api-key.service';
import { resolveSsoOrganization } from './sso-trust';
import { IS_PUBLIC_KEY, OrganizationRoute } from './sso.guard';
import { OCEAN_SESSION_COOKIE, OCEAN_SESSION_MAX_AGE_MS, readCookie } from './auth-cookie';

const Public = () => SetMetadata(IS_PUBLIC_KEY, true);

@Controller('api/auth')
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly apiKeyService: ApiKeyService,
  ) {}

  /**
   * POST /api/auth/register
   * 用户注册接口
   */
  @Public()
  @Post('register')
  async register(
    @Body() body: any,
    @Headers('user-agent') userAgent: string | undefined,
    @Ip() ip: string,
    @Res({ passthrough: true }) response: Response,
  ) {
    const { email, password, name } = body;
    if (!email || !password) {
      throw new UnauthorizedException(
        'Authentication Failed: Email and password are required.',
      );
    }
    const result = await this.authService.register(email, password, name, userAgent, ip);
    this.setSessionCookie(response, result.access_token);
    return result;
  }

  /**
   * POST /api/auth/login
   * 用户登录接口
   */
  @Public()
  @Post('login')
  async login(
    @Body() body: any,
    @Headers('user-agent') userAgent: string | undefined,
    @Ip() ip: string,
    @Res({ passthrough: true }) response: Response,
  ) {
    const { username, email, password } = body;
    const identifier = username || email;

    if (!identifier || !password) {
      throw new UnauthorizedException(
        'Authentication Failed: Credentials required.',
      );
    }

    const user = await this.authService.validateUser(identifier, password);
    if (!user) {
      throw new UnauthorizedException('Invalid credentials.');
    }

    const result = await this.authService.login(user, userAgent, ip);
    this.setSessionCookie(response, result.access_token);
    return result;
  }

  @Public()
  @Post('logout')
  async logout(@Req() req: any, @Res({ passthrough: true }) response: Response) {
    const authorization = req.headers.authorization;
    const token = authorization?.startsWith('Bearer ')
      ? authorization.slice(7)
      : readCookie(req.headers.cookie, OCEAN_SESSION_COOKIE);
    await this.authService.endLoginSession(token);
    response.clearCookie(OCEAN_SESSION_COOKIE, {
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production',
      path: '/',
    });
    return { success: true };
  }

  @Get('organizations')
  @OrganizationRoute()
  async listOrganizations(@Req() req: any) {
    const userId = req.user?.dbId;
    if (!userId) throw new UnauthorizedException('Authentication required.');

    return {
      organizationId: req.user.organizationId ?? null,
      memberships: await this.authService.listOrganizations(userId),
    };
  }

  @Post('organizations/:organizationId/switch')
  @OrganizationRoute()
  async switchOrganization(
    @Req() req: any,
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @Res({ passthrough: true }) response: Response,
  ) {
    const userId = this.organizationAccount(req);
    if (!req.user.loginSessionId) throw new ForbiddenException('A login session is required.');
    const result = await this.authService.switchOrganization(userId, req.user.loginSessionId, organizationId);
    this.setSessionCookie(response, result.access_token);
    return result;
  }

  @Post('organizations')
  @OrganizationRoute()
  async createOrganization(@Req() req: any, @Body('name') name: unknown) {
    return this.authService.createEnterpriseOrganization(this.organizationAccount(req), name);
  }

  @Get('organization-invitations')
  @OrganizationRoute()
  async listOrganizationInvitations(@Req() req: any) {
    return { invitations: await this.authService.listOrganizationInvitations(this.organizationAccount(req)) };
  }

  @Post('organizations/:organizationId/invitations')
  @OrganizationRoute()
  async inviteOrganizationMember(
    @Req() req: any,
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @Body('userId', ParseUUIDPipe) userId: string,
  ) {
    return this.authService.inviteOrganizationMember(this.organizationAccount(req), organizationId, userId);
  }

  @Post('organization-invitations/:organizationId/accept')
  @OrganizationRoute()
  async acceptOrganizationInvitation(
    @Req() req: any,
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
  ) {
    return this.authService.acceptOrganizationInvitation(this.organizationAccount(req), organizationId);
  }

  @Post('organizations/:organizationId/members/:userId/sso-identity')
  @OrganizationRoute()
  async bindEnterpriseSsoIdentity(
    @Req() req: any,
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @Param('userId', ParseUUIDPipe) userId: string,
    @Body('issuer') issuer: unknown,
    @Body('subject') subject: unknown,
  ) {
    const actorId = this.organizationAccount(req);
    if (req.user.authType === 'sso' || req.user.organizationId !== organizationId) {
      throw new ForbiddenException('An interactive session in the enterprise organization is required.');
    }
    if (typeof issuer !== 'string' || typeof subject !== 'string' || !subject.trim() ||
        subject.length > 255 || resolveSsoOrganization(issuer, process.env.SSO_ORGANIZATION_MAP ?? '') !== organizationId) {
      throw new BadRequestException('A configured issuer and valid subject are required.');
    }
    await this.authService.bindEnterpriseSsoIdentity(actorId, organizationId, userId, issuer, subject);
    return { success: true };
  }

  @Delete('organizations/:organizationId/members/:userId')
  @OrganizationRoute()
  async removeOrganizationMember(
    @Req() req: any,
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @Param('userId', ParseUUIDPipe) userId: string,
  ) {
    await this.authService.removeOrganizationMember(this.organizationAccount(req), organizationId, userId);
    return { success: true };
  }

  private organizationAccount(req: any): string {
    if (!req.user?.dbId) throw new UnauthorizedException('Authentication required.');
    if (req.user.authType === 'api-key') throw new ForbiddenException('An interactive login is required.');
    return req.user.dbId;
  }

  @Get('login-devices')
  async listLoginDevices(@Req() req: any) {
    const sessions = await this.authService.listLoginSessions(req.user.dbId);
    return {
      devices: sessions.map(({ id, ...session }) => ({
        ...session,
        id,
        current: id === req.user.loginSessionId,
      })),
    };
  }

  @Delete('login-devices/:id')
  async revokeLoginDevice(@Req() req: any, @Param('id') id: string) {
    const userId = req.user?.dbId;
    if (!userId) throw new UnauthorizedException('Authentication required.');

    await this.authService.revokeLoginSession(userId, id);
    return { success: true };
  }

  /**
   * POST /api/auth/api-keys
   * 创建 API Key（用户登录后使用）
   */
  @Post('api-keys')
  @OrganizationRoute()
  async createApiKey(@Req() req: any, @Body() body: CreateApiKeyDto) {
    return this.apiKeyService.createApiKey(this.organizationAccount(req), body, req.user.organizationId);
  }

  /**
   * GET /api/auth/api-keys
   * 列出当前用户的所有 API Key
   */
  @Get('api-keys')
  @OrganizationRoute()
  async listApiKeys(@Req() req: any) {
    const userId = req.user?.dbId;
    if (!userId) {
      throw new UnauthorizedException('Authentication required.');
    }
    return this.apiKeyService.listApiKeys(userId, req.user.organizationId);
  }

  /**
   * DELETE /api/auth/api-keys/:id
   * 撤销 API Key
   */
  @Delete('api-keys/:id')
  @OrganizationRoute()
  async revokeApiKey(@Req() req: any, @Param('id') id: string) {
    return this.apiKeyService.revokeApiKey(this.organizationAccount(req), id, req.user.organizationId);
  }

  private setSessionCookie(response: Response, token: string) {
    response.cookie(OCEAN_SESSION_COOKIE, token, {
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production',
      path: '/',
      maxAge: OCEAN_SESSION_MAX_AGE_MS,
    });
  }
}
