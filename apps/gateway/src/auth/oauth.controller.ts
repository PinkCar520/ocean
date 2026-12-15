import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Post,
  Query,
  Req,
  Res,
  SetMetadata,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { createHash, randomBytes } from 'node:crypto';
import { JwtService } from '@nestjs/jwt';
import { OAuthService } from './oauth.service';
import { renderOAuthLogin } from './oauth-login-page';
import { UserService } from './user.service';
import { AuthService } from './auth.service';
import { OCEAN_SESSION_COOKIE, readCookie } from './auth-cookie';
import { IS_PUBLIC_KEY } from './sso.guard';

const Public = () => SetMetadata(IS_PUBLIC_KEY, true);
const authorizationAudience = 'ocean-cli-authorization';
const cookiePath = '/api/auth/oauth';
const lifetimeSeconds = 5 * 60;
const proofPattern = /^[A-Za-z0-9_-]{43}$/;
const verifierPattern = /^[A-Za-z0-9._~-]{43,128}$/;

type AuthorizationRequest = {
  requestId: string;
  redirectUri: string;
  state: string;
  codeChallenge: string;
  browserNonce: string;
  loginSessionId?: string;
};

function requestCookie(requestId: string) {
  return 'ocean_cli_' + requestId;
}

@Controller('api/auth')
export class OAuthController {
  constructor(
    private readonly oauthService: OAuthService,
    private readonly jwtService: JwtService,
    private readonly userService: UserService,
    private readonly authService: AuthService,
  ) {}

  @Public()
  @Get('oauth/authorize')
  async oauthAuthorize(
    @Query() query: Record<string, unknown>,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    res.setHeader('Cache-Control', 'no-store');
    if (query.response_type !== 'code' || query.code_challenge_method !== 'S256' ||
        typeof query.state !== 'string' || !/^[a-f0-9]{32}$/.test(query.state) ||
        typeof query.code_challenge !== 'string' || !proofPattern.test(query.code_challenge) ||
        typeof query.redirect_uri !== 'string' || !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/callback$/.test(query.redirect_uri) ||
        Number(query.redirect_uri.split(':')[2].split('/')[0]) > 65535) {
      throw new BadRequestException('Invalid CLI authorization request. Use an updated Ocean CLI.');
    }
    const account = await this.resolveBrowserAccount(req);
    const requestId = createHash('sha256').update(query.state).update(query.code_challenge).digest('hex');
    const cookieName = requestCookie(requestId);
    const browserNonce = randomBytes(32).toString('base64url');
    const authorization: AuthorizationRequest = {
      requestId,
      redirectUri: query.redirect_uri,
      state: query.state,
      codeChallenge: query.code_challenge,
      browserNonce,
      loginSessionId: account?.loginSessionId,
    };
    const transaction = this.jwtService.sign(authorization, {
      audience: authorizationAudience,
      expiresIn: lifetimeSeconds,
    });
    res.cookie(cookieName, browserNonce, {
      httpOnly: true, sameSite: 'lax', secure: req.secure,
      path: cookiePath, maxAge: lifetimeSeconds * 1000,
    });
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'DENY');
    res.type('html').send(renderOAuthLogin({ transaction, account, language: req.headers['accept-language'] }));
  }

  @Public()
  @Post('oauth/authorize')
  async confirmAuthorization(
    @Body() body: { transaction?: string; mode?: string; email?: string; password?: string },
    @Req() req: Request,
    @Res() res: Response,
  ) {
    res.setHeader('Cache-Control', 'no-store');
    let authorization: AuthorizationRequest;
    try {
      authorization = this.jwtService.verify(body?.transaction ?? '', { audience: authorizationAudience });
    } catch {
      throw new UnauthorizedException('CLI authorization expired. Start again from Ocean CLI.');
    }
    const cookieName = requestCookie(authorization.requestId);
    if (readCookie(req.headers.cookie, cookieName) !== authorization.browserNonce) {
      throw new UnauthorizedException('CLI authorization is unavailable in this browser session.');
    }

    let user: { id: string; workId: string };
    if (body.mode === 'current') {
      const session = await this.resolveBrowserAccount(req);
      if (!session || session.loginSessionId !== authorization.loginSessionId) {
        throw new UnauthorizedException('The browser login changed. Sign in again to continue.');
      }
      user = session;
    } else if (body.mode === 'password' && typeof body.email === 'string' && typeof body.password === 'string') {
      const authenticated = await this.authService.validateUser(body.email, body.password);
      if (!authenticated) throw new UnauthorizedException('Invalid credentials.');
      user = authenticated;
    } else {
      throw new BadRequestException('Choose an account to continue.');
    }

    const code = await this.oauthService.generateAuthCode(user.id, user.workId, authorization);
    const callback = new URL(authorization.redirectUri);
    callback.searchParams.set('code', code);
    callback.searchParams.set('state', authorization.state);
    res.clearCookie(cookieName, { path: cookiePath, secure: req.secure, httpOnly: true, sameSite: 'lax' });
    res.json({ callbackUrl: callback.href });
  }

  @Public()
  @Post('oauth/token')
  async exchangeToken(@Body() body: { code?: string; name?: string; redirect_uri?: string; code_verifier?: string }) {
    if (typeof body?.code !== 'string' || typeof body.redirect_uri !== 'string' ||
        typeof body.code_verifier !== 'string' || !verifierPattern.test(body.code_verifier)) {
      throw new UnauthorizedException('Invalid authorization code or proof.');
    }
    const result = await this.oauthService.exchangeCodeForApiKey(
      body.code,
      typeof body.name === 'string' && body.name ? body.name : 'CLI Login',
      body.redirect_uri,
      createHash('sha256').update(body.code_verifier).digest('base64url'),
    );
    if (!result) throw new UnauthorizedException('Invalid or expired code.');
    return result;
  }

  private async resolveBrowserAccount(req: Request) {
    const token = readCookie(req.headers.cookie, OCEAN_SESSION_COOKIE);
    if (!token) return undefined;
    let claims: { sub?: string; workId?: string; jti?: string };
    try {
      claims = this.jwtService.verify(token);
    } catch {
      return undefined;
    }
    if (typeof claims.sub !== 'string' || typeof claims.workId !== 'string' || typeof claims.jti !== 'string' ||
        !(await this.userService.hasLoginSession(claims.jti, claims.sub))) return undefined;
    const user = await this.userService.getUserFullProfile(claims.workId);
    if (!user || user.id !== claims.sub) return undefined;
    return { id: user.id, workId: user.workId, name: user.name || user.workId, email: user.email, loginSessionId: claims.jti };
  }
}
