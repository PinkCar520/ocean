import {
  BadRequestException,
  Controller,
  Get,
  Post,
  Query,
  Body,
  Req,
  Res,
  SetMetadata,
  UnauthorizedException,
} from '@nestjs/common';
import { Response } from 'express';
import { JwtService } from '@nestjs/jwt';
import { renderOAuthLogin } from './oauth-login-page';
import { OAuthService } from './oauth.service';
import { UserService } from './user.service';
import { IS_PUBLIC_KEY, OrganizationRoute } from './sso.guard';

const Public = () => SetMetadata(IS_PUBLIC_KEY, true);

function cliCallback(redirectUri: string, port: string) {
  let url: URL;
  try {
    url = new URL(redirectUri || `http://localhost:${port}/callback`);
  } catch {
    throw new BadRequestException('Invalid CLI callback.');
  }
  if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(url.hostname) ||
      !url.port || url.pathname !== '/callback' || url.username || url.password || url.search || url.hash) {
    throw new BadRequestException('CLI callback must use a loopback address.');
  }
  return url;
}

@Controller('api/auth')
export class OAuthController {
  constructor(
    private oauthService: OAuthService,
    private jwtService: JwtService,
    private userService: UserService,
  ) {}

  /**
   * GET /api/auth/oauth/authorize
   * OAuth authorize page -- shows login form or redirects if already logged in.
   * Query params: client_id, redirect_uri, state, response_type
   */
  @Public()
  @Get('oauth/authorize')
  async oauthAuthorize(
    @Query('redirect_uri') redirectUri: string,
    @Query('state') state: string,
    @Query('port') port: string,
    @Req() req: any,
    @Res() res: Response,
  ) {
    const callback = cliCallback(redirectUri, port);
    const html = renderOAuthLogin({
      redirectUri: callback.href, state, port,
      language: req.headers?.['accept-language'],
      organizationsEnabled: process.env.OCEAN_ORGANIZATIONS_ENABLED === 'true',
    });
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(html);
  }

  @Post('oauth/code')
  @OrganizationRoute()
  async authorizeCli(@Req() req: any) {
    if (!req.user?.loginSessionId || (process.env.OCEAN_ORGANIZATIONS_ENABLED === 'true' && !req.user.organizationId)) {
      throw new UnauthorizedException('Select a valid login session before authorizing the CLI.');
    }
    return { code: await this.oauthService.generateAuthCode(req.user.dbId, req.user.workId, req.user.organizationId) };
  }

  /**
   * GET /api/auth/oauth/callback
   * Internal endpoint: receives JWT token after login, generates code, redirects to CLI callback.
   */
  @Public()
  @Get('oauth/callback')
  async oauthCallback(
    @Query('token') token: string,
    @Query('redirect_uri') redirectUri: string,
    @Query('state') state: string,
    @Query('port') port: string,
    @Res() res: Response,
  ) {
    if (!token) {
      throw new UnauthorizedException('Missing token.');
    }

    // Decode JWT with signature verification
    let payload: any;
    try {
      payload = this.jwtService.verify(token);
    } catch {
      throw new UnauthorizedException('Invalid or expired token.');
    }

    if (payload.organizationId !== undefined) {
      throw new UnauthorizedException('Organization login is unavailable for this OAuth flow.');
    }
    if (payload.jti && !(await this.userService.hasLoginSession(payload.jti, payload.sub))) {
      throw new UnauthorizedException('Login session has ended.');
    }

    // Generate auth code
    const code = await this.oauthService.generateAuthCode(
      payload.sub,
      payload.workId,
    );

    // Redirect to CLI local callback
    const target = cliCallback(redirectUri, port);
    target.searchParams.set('state', state || '');
    target.searchParams.set('code', code);
    res.redirect(target.href);
  }

  /**
   * POST /api/auth/oauth/token
   * Exchange auth code for API Key (called by CLI callback server).
   */
  @Public()
  @Post('oauth/token')
  async exchangeToken(@Body() body: { code: string; name?: string }) {
    if (!body.code) {
      throw new UnauthorizedException('Missing code.');
    }

    const result = await this.oauthService.exchangeCodeForApiKey(
      body.code,
      body.name || 'CLI Login',
    );
    if (!result) {
      throw new UnauthorizedException('Invalid or expired code.');
    }
    return result;
  }
}
