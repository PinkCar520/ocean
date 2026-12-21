import { createGatewayToolAuthorization } from './core-tool-authorization';
import { PermissionService } from '../skill/permission.service';

describe('Gateway shared tool policy adapter', () => {
 it('preserves per-user layered permission decisions and policy versions', async () => {
  const calls: unknown[][] = [];
  const permissions = {
   resolveAutoDecision: async (...args: unknown[]) => { calls.push(args); return { action: 'deny' }; },
   ensureUserPolicy: async (userId: string) => { calls.push(['ensure', userId]); },
   getPolicyVersion: (userId: string, sessionMode?: string) => `gateway-policy-${userId}-${sessionMode}`,
  } as unknown as PermissionService;
  const authorization = createGatewayToolAuthorization(permissions, 'alice', undefined, 'do it', 'manual');
  const context = { runId: 'run', invocationId: 'call', toolName: 'shell', input: {} };
  await expect(authorization.evaluate(context)).resolves.toBe('deny');
  await expect(authorization.policyVersion?.()).resolves.toBe('gateway-policy-alice-manual');
  expect(calls[0][0]).toBe('alice');
  expect(calls[0][1]).toBe('shell');
  expect(calls).toContainEqual(['ensure', 'alice']);
  expect(authorization.approve).toBeUndefined();
 });
});
