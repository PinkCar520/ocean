import {
  CanActivate,
  ExecutionContext,
  Injectable,
  ForbiddenException,
  SetMetadata,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { isSsoRequestTrusted, resolveSsoOrganization } from './sso-trust';
import { UserService } from './user.service';
import { ApiKeyService } from './api-key.service';
import { OCEAN_SESSION_COOKIE, readCookie } from './auth-cookie';

export const IS_PUBLIC_KEY = 'isPublic';
const ORGANIZATION_ROUTE = 'organizationRoute';
export const OrganizationRoute = () => SetMetadata(ORGANIZATION_ROUTE, true);

@Injectable()
export class SsoAuthGuard implements CanActivate {
  constructor(
    private reflector: Reflector,
    private jwtService: JwtService,
    private userService: UserService,
    private apiKeyService: ApiKeyService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;
    const acceptsOrganization = this.reflector.getAllAndOverride<boolean>(ORGANIZATION_ROUTE, [
      context.getHandler(),
      context.getClass(),
    ]);

    const request = context.switchToHttp().getRequest();
    const authHeader = request.headers['authorization'] || '';
    const xSsoToken = request.headers['x-sso-token'];

    // ── 1. API Key ──
    const bearerToken = authHeader.startsWith('Bearer ')
      ? authHeader.slice(7)
      : authHeader;
    if (bearerToken.startsWith('ocean_sk_')) {
      const user = await this.apiKeyService.findUserByApiKey(bearerToken);
      if (user) {
        if (user.organizationId && !acceptsOrganization) {
          throw new ForbiddenException('Organization access is unavailable for this request.');
        }
        const dbUser = await this.userService.getUserFullProfile(user.workId);
        request.user = {
          workId: user.workId,
          dbId: user.userId,
          name: dbUser?.name || user.workId,
          preferences: dbUser?.preferences,
          role: 'developer',
          authType: 'api-key',
          ...(user.organizationId && { organizationId: user.organizationId, organizationRole: user.organizationRole }),
        };
        return true;
      }
      console.warn('[SsoAuthGuard] Invalid or expired API Key');
      throw new UnauthorizedException('Invalid or expired API Key.');
    }

    // ── 2. JWT Bearer Token (with signature verification and expiry check) ──
    const cookieToken = readCookie(
      request.headers.cookie,
      OCEAN_SESSION_COOKIE,
    );
    const jwtToken = bearerToken || cookieToken || '';
    if (jwtToken && jwtToken.split('.').length === 3) {
      try {
        // Use JwtService to verify signature and expiration
        const payload = this.jwtService.verify(jwtToken);
        const dbUser = await this.userService.getUserFullProfile(
          payload.workId,
        );
        const organizationId = payload.organizationId;
        if (organizationId !== undefined && (typeof organizationId !== 'string' || !payload.jti)) {
          throw new UnauthorizedException('Invalid organization credential.');
        }
        if (!dbUser || dbUser.id !== payload.sub || (payload.jti && !(await this.userService.hasLoginSession(payload.jti, payload.sub, organizationId)))) {
          throw new UnauthorizedException('Login session has ended.');
        }
        const membership = organizationId
          ? await this.userService.getOrganizationMembership(payload.sub, organizationId)
          : undefined;
        if (organizationId && (!membership || !acceptsOrganization)) {
          throw new ForbiddenException('Organization access is unavailable for this request.');
        }
        request.user = {
          loginSessionId: payload.jti,
          workId: payload.workId,
          dbId: payload.sub,
          name: payload.name || payload.workId,
          preferences: dbUser?.preferences,
          role: 'developer',
          authType: bearerToken ? 'jwt' : 'cookie',
          ...(membership && { organizationId, organizationRole: membership.role }),
        };
        if (payload.jti) {
          const sessionId = payload.jti;
          request.res?.once('finish', () => {
            if (request.res.statusCode < 400) {
              void this.userService.recordLoginActivity(sessionId, payload.sub).catch((error) => {
                console.warn('[SsoAuthGuard] Failed to record login activity:', error.code ?? error.name);
              });
            }
          });
        }
        return true;
      } catch (err: any) {
        if (err instanceof UnauthorizedException || err instanceof ForbiddenException) throw err;
        console.error('[SsoAuthGuard] JWT verification failed:', err.message);
        // JWT verification failed (invalid signature, expired, etc.)
        // Fall through to other auth methods or throw at the end
      }
    }

    // ── 3. SSO Headers（Phase 7：仅可信代理来源）──
    if (xSsoToken) {
      // 默认关闭：未配置 SSO_TRUSTED_PROXY 时忽略 SSO 头，防止任意客户端伪造身份
      const ssoTrust = process.env.SSO_TRUSTED_PROXY ?? '';
      const enterpriseSso = process.env.SSO_ORGANIZATION_MAP !== undefined || request.headers['x-sso-issuer'] !== undefined;
      const peer = request.socket?.remoteAddress?.replace(/^::ffff:/, '');
      if (!isSsoRequestTrusted(enterpriseSso ? peer : request.ip, ssoTrust)) {
        console.warn(
          '[SsoAuthGuard] SSO headers ignored: request source not trusted',
        );
        throw new UnauthorizedException(
          'SSO headers not trusted from this source.',
        );
      }
      const workId = request.headers['x-user-id'] as string;
      if (!workId) {
        console.warn('[SsoAuthGuard] Missing Work-ID in SSO headers');
        throw new UnauthorizedException('Missing Work-ID.');
      }
      if (enterpriseSso) {
        const issuer = request.headers['x-sso-issuer'];
        const organizationId = resolveSsoOrganization(issuer, process.env.SSO_ORGANIZATION_MAP ?? '');
        if (!organizationId || typeof issuer !== 'string' || typeof workId !== 'string') {
          throw new UnauthorizedException('Enterprise SSO identity is not configured.');
        }
        const member = await this.userService.findEnterpriseSsoMember(organizationId, issuer, workId);
        if (!member || !acceptsOrganization) {
          throw new ForbiddenException('Organization access is unavailable for this request.');
        }
        request.user = {
          workId: member.user.workId,
          dbId: member.user.id,
          name: member.user.name || member.user.workId,
          preferences: member.user.preferences,
          role: 'developer',
          authType: 'sso',
          organizationId,
          organizationRole: member.role,
        };
        return true;
      }
      const userName = (request.headers['x-user-name'] as string) || workId;
      const dbUser = await this.userService.syncUserFromSso(workId, userName);
      request.user = {
        workId,
        dbId: dbUser?.id,
        name: dbUser?.name || userName,
        preferences: dbUser?.preferences,
        role: 'developer',
        authType: 'sso',
      };
      return true;
    }

    console.warn(
      '[SsoAuthGuard] Authentication failed: No valid token or SSO headers found',
    );
    throw new UnauthorizedException('Authentication required.');
  }
}
