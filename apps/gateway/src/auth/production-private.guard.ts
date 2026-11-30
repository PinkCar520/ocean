import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';

/**
 * Legacy shared infrastructure without an audited operator authorization model.
 * Production must not execute these routes, even for an authenticated user.
 * This is deliberately fail-closed, not a role or network-location assertion.
 */
@Injectable()
export class ProductionPrivateGuard implements CanActivate {
  canActivate(_context: ExecutionContext): boolean {
    if (process.env.NODE_ENV === 'production') {
      throw new ForbiddenException('This legacy capability is unavailable in production.');
    }
    return true;
  }
}
