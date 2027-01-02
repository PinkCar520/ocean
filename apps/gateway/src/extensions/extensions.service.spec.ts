import { randomBytes } from 'node:crypto';
import { ExtensionsService } from './extensions.service';
import { PRESET_EXTENSIONS } from './extension-catalog';

function fakePrisma() {
  const grants: any[] = [];
  const installs: any[] = [];
  const audits: any[] = [];
  return {
    grants, installs, audits,
    skill: { findMany: async () => [] },
    mCPServer: { findMany: async () => [] },
    skillInstallation: { findMany: async () => [] },
    extensionGrant: {
      findMany: async ({ where }: any) =>
        grants.filter((g) => g.userId === where.userId),
      upsert: async ({ where, create, update }: any) => {
        const existing = grants.find(
          (g) => g.extensionKey === where.extensionKey_userId.extensionKey
            && g.userId === where.extensionKey_userId.userId,
        );
        if (existing) {
          Object.assign(existing, update);
          return existing;
        }
        const row = {
          ...create,
          grantedAt: new Date(),
          expiresAt: null,
          failureReason: create.failureReason ?? null,
          tokenHint: create.tokenHint ?? null,
          accountLabel: create.accountLabel ?? null,
        };
        grants.push(row);
        return row;
      },
      updateMany: async ({ where, data }: any) => {
        for (const grant of grants) {
          if (grant.extensionKey === where.extensionKey
            && grant.userId === where.userId) Object.assign(grant, data);
        }
        return { count: 1 };
      },
    },
    extensionInstall: {
      findMany: async ({ where }: any) =>
        installs.filter((i) => i.userId === where.userId),
      upsert: async ({ where, create, update }: any) => {
        const existing = installs.find(
          (i) => i.extensionKey === where.extensionKey_userId.extensionKey
            && i.userId === where.extensionKey_userId.userId,
        );
        if (existing) {
          Object.assign(existing, update);
          return existing;
        }
        const row = { health: 'unknown', syncState: 'synced', ...create };
        installs.push(row);
        return row;
      },
    },
    extensionAudit: {
      create: async ({ data }: any) => { audits.push(data); return data; },
    },
  };
}

describe('ExtensionsService', () => {
  const oauth: any = {
    status: async () => ({ connected: false }),
    disconnect: async () => ({ connected: false }),
  };

  it('lists seven preset groups as unified entities with one state', async () => {
    const service = new ExtensionsService(fakePrisma() as any, {} as any, oauth);
    const items = await service.list('user-1');
    expect(items).toHaveLength(PRESET_EXTENSIONS.length);
    expect(items.map((i) => i.entity.key)).toContain('official.notion');
    expect(items.every((i) => i.state === 'pending_authorization')).toBe(true);
    const google = items.find((i) => i.entity.key === 'official.google-workspace');
    expect(google?.entity.forms.protocol?.endpoints).toHaveLength(9);
  });

  it('token connect encrypts, authorizes, audits, and revoke clears', async () => {
    process.env.OCEAN_MCP_OAUTH_KEY = randomBytes(32).toString('base64');
    const prisma = fakePrisma();
    const service = new ExtensionsService(prisma as any, {} as any, oauth);
    const result = await service.connectWithToken('user-1', 'official.github', {
      token: 'secret-token-1234',
      accessTier: 'write',
    });
    expect(result.tokenHint).toBe('1234');
    expect(prisma.grants[0].tokenCiphertext).not.toContain('secret-token');
    let items = await service.list('user-1');
    expect(items.find((i) => i.entity.key === 'official.github')?.state)
      .toBe('authorized');
    // Per-user isolation: another user still sees pending.
    items = await service.list('user-2');
    expect(items.find((i) => i.entity.key === 'official.github')?.state)
      .toBe('pending_authorization');

    await service.revoke('user-1', 'official.github');
    expect(prisma.grants[0].tokenCiphertext).toBeNull();
    expect(prisma.audits.map((a: any) => a.action)).toEqual(['grant', 'revoke']);
  });

  it('refuses plaintext token storage without an encryption key', async () => {
    delete process.env.OCEAN_MCP_OAUTH_KEY;
    const service = new ExtensionsService(fakePrisma() as any, {} as any, oauth);
    await expect(service.connectWithToken('user-1', 'official.github', {
      token: 'secret-token-1234',
    })).rejects.toThrow(/refusing plaintext/);
  });
});
