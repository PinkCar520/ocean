import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { isSsoRequestTrusted } from './sso-trust';
import { UserService } from './user.service';
import { ApiKeyService } from './api-key.service';
import { OCEAN_SESSION_COOKIE, readCookie } from './auth-cookie';
import { OloDeviceService } from '../olo/olo-device.service';

export const IS_PUBLIC_KEY = 'isPublic';

@Injectable()
export class SsoAuthGuard implements CanActivate {
  constructor(
    private reflector: Reflector,
    private jwtService: JwtService,
    private userService: UserService,
    private apiKeyService: ApiKeyService,
    @Optional() private oloDevices?: OloDeviceService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const request = context.switchToHttp().getRequest();
    const authHeader = request.headers['authorization'] || '';
    const xSsoToken = request.headers['x-sso-token'];

    const bearerToken = authHeader.startsWith('Bearer ')
      ? authHeader.slice(7)
      : authHeader;

    // ── 0. Registered device credential ──
    // Least privilege: a device credential submits device turns and
    // observations and reads its unified-memory snapshot only;
    // management and notification reads are refused.
    // Unknown, revoked and deregistered devices are all forbidden;
    // known-device rejections are audited by the device service.
    if (bearerToken.startsWith('ocean_olo_')) {
      const device = await this.oloDevices?.authenticate(bearerToken);
      if (!device) {
        throw new ForbiddenException('Device is not registered or its credential is no longer valid.');
      }
      const path = String(request.url ?? '').split('?')[0];
      const devicePostPaths = ['/api/runs/olo', '/api/olo/observations'];
      const allowed =
        (request.method === 'POST' && devicePostPaths.includes(path)) ||
        (request.method === 'GET' && path === '/api/olo/memories');
      if (!allowed) {
        throw new ForbiddenException(
          'Device credentials may only submit device turns and observations and read the memory snapshot.',
        );
      }
      request.user = {
        workId: device.workId,
        dbId: device.userId,
        role: 'device',
        authType: 'olo-device',
        oloDevice: device,
      };
      return true;
    }

    // ── 1. API Key ──
    if (bearerToken.startsWith('ocean_sk_')) {
      const user = await this.apiKeyService.findUserByApiKey(bearerToken);
      if (user) {
        const dbUser = await this.userService.getUserFullProfile(user.workId);
        request.user = {
          workId: user.workId,
          dbId: user.userId,
          name: dbUser?.name || user.workId,
          preferences: dbUser?.preferences,
          role: 'developer',
          authType: 'api-key',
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
        if (!dbUser || (payload.jti && !(await this.userService.hasLoginSession(payload.jti, payload.sub)))) {
          throw new UnauthorizedException('Login session has ended.');
        }
        request.user = {
          loginSessionId: payload.jti,
          workId: payload.workId,
          dbId: payload.sub,
          name: payload.name || payload.workId,
          preferences: dbUser?.preferences,
          role: 'developer',
          authType: bearerToken ? 'jwt' : 'cookie',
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
        console.error('[SsoAuthGuard] JWT verification failed:', err.message);
        // JWT verification failed (invalid signature, expired, etc.)
        // Fall through to other auth methods or throw at the end
      }
    }

    // ── 3. SSO Headers（Phase 7：仅可信代理来源）──
    if (xSsoToken) {
      // 默认关闭：未配置 SSO_TRUSTED_PROXY 时忽略 SSO 头，防止任意客户端伪造身份
      const ssoTrust = process.env.SSO_TRUSTED_PROXY ?? '';
      if (!isSsoRequestTrusted(request.ip, ssoTrust)) {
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
