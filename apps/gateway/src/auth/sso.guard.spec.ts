import { ForbiddenException, type ExecutionContext } from '@nestjs/common';
import { SsoAuthGuard } from './sso.guard';

function setup(organizationRoute: boolean) {
  const request = { headers: { authorization: 'Bearer signed.jwt.token' }, user: undefined };
  const context = {
    getHandler: () => undefined,
    getClass: () => undefined,
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
  const reflector = { getAllAndOverride: (key: string) => key === 'organizationRoute' && organizationRoute };
  const jwt = { verify: () => ({ sub: 'user-1', jti: 'session-1', workId: 'work-1', organizationId: 'org-1' }) };
  const users = {
    getUserFullProfile: jest.fn().mockResolvedValue({ id: 'user-1' }),
    hasLoginSession: jest.fn().mockResolvedValue(true),
    getOrganizationMembership: jest.fn().mockResolvedValue({ role: 'MEMBER' }),
  };
  const guard = new SsoAuthGuard(reflector as never, jwt as never, users as never, {} as never);
  return { guard, context, request, users };
}

it('resolves the organization and role from a live session and its membership', async () => {
  const { guard, context, request, users } = setup(true);
  await expect(guard.canActivate(context)).resolves.toBe(true);
  expect(users.hasLoginSession).toHaveBeenCalledWith('session-1', 'user-1', 'org-1');
  expect(request.user).toMatchObject({ dbId: 'user-1', organizationId: 'org-1', organizationRole: 'MEMBER' });
});

it('rejects organization credentials on legacy routes', async () => {
  const { guard, context } = setup(false);
  await expect(guard.canActivate(context)).rejects.toBeInstanceOf(ForbiddenException);
});

it('rejects organization credentials after the membership is removed', async () => {
  const { guard, context, users } = setup(true);
  users.getOrganizationMembership.mockResolvedValue(null);
  await expect(guard.canActivate(context)).rejects.toBeInstanceOf(ForbiddenException);
});
