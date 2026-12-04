import {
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
import { OAuthService } from './oauth.service';
import { renderOAuthLogin } from './oauth-login-page';
import { UserService } from './user.service';
import { IS_PUBLIC_KEY } from './sso.guard';

const Public = () => SetMetadata(IS_PUBLIC_KEY, true);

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
    // If user is already authenticated via JWT
    if (req.user?.workId) {
      const code = await this.oauthService.generateAuthCode(
        req.user.dbId,
        req.user.workId,
      );
      const callbackUrl = redirectUri || `http://localhost:${port}/callback`;
      const separator = callbackUrl.includes('?') ? '&' : '?';
      const finalUrl = `${callbackUrl}${separator}code=${code}&state=${state || ''}`;
      return res.redirect(finalUrl);
    }

    const html = renderOAuthLogin({ redirectUri, state, port, language: req.headers?.['accept-language'] });
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(html);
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

    if (payload.jti && !(await this.userService.hasLoginSession(payload.jti, payload.sub))) {
      throw new UnauthorizedException('Login session has ended.');
    }

    // Generate auth code
    const code = await this.oauthService.generateAuthCode(
      payload.sub,
      payload.workId,
    );

    // Redirect to CLI local callback
    const callbackUrl = redirectUri || `http://localhost:${port}/callback`;
    const separator = callbackUrl.includes('?') ? '&' : '?';
    const finalUrl = `${callbackUrl}${separator}code=${code}&state=${state || ''}`;
    res.redirect(finalUrl);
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
