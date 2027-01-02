import { randomBytes } from 'node:crypto';
import { ExtensionsService } from './extensions.service';
import { DIRECTORY_PRESETS, PRESET_EXTENSIONS } from './extension-catalog';

function fakePrisma(rows: { skills?: any[]; servers?: any[] } = {}) {
  const grants: any[] = [];
  const installs: any[] = [];
  const audits: any[] = [];
  return {
    grants, installs, audits,
    skill: { findMany: async () => rows.skills ?? [] },
    mCPServer: { findMany: async () => rows.servers ?? [] },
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

  it('lists the full preset catalog as unified entities with one state', async () => {
    const service = new ExtensionsService(fakePrisma() as any, {} as any, oauth);
    const items = await service.list('user-1');
    // Official presets plus the community catalog snapshot fill
    // the directory to its 500-entry target.
    expect(items.length).toBeGreaterThanOrEqual(500); // floor, no cap
    expect(PRESET_EXTENSIONS.length).toBe(2728);
    // Full directory reconciliation: 2,617 entries, 132 already
    // covered by hand presets on identical endpoint or pack name.
    expect(DIRECTORY_PRESETS.length).toBe(2485);
    expect(DIRECTORY_PRESETS.length + 132).toBe(2617);
    const community = items.filter(
      (i) => i.entity.catalogTier === 'community',
    );
    expect(community.length).toBeGreaterThan(0);
    expect(community.every((i) => !i.entity.verified)).toBe(true);
    expect(items.filter((i) => i.origin === 'preset'))
      .toHaveLength(PRESET_EXTENSIONS.length);
    const keys = items.map((i) => i.entity.key);
    for (const key of [
      'official.github', 'official.canva', 'official.supabase',
      'official.airtable', 'official.square', 'official.paypal',
      'official.stripe', 'official.cloudflare', 'official.asana',
      'official.box', 'official.vercel', 'official.figma-local',
      'official.slack', 'official.neon', 'official.posthog',
    ]) expect(keys).toContain(key);
    // Google Workspace products are separate entries, one identity each.
    const google = items.filter((i) => i.entity.key.startsWith('official.google-'));
    expect(google).toHaveLength(11);
    expect(new Set(google.map(
      (i) => i.entity.forms.protocol?.endpoint,
     )).size).toBe(11);
    // Every preset carries examples and a long description for detail.
    const presets = items.filter((i) => i.origin === 'preset');
    expect(presets.every((i) => (i.entity.examples?.length ?? 0) > 0)).toBe(true);
    expect(presets.every((i) => i.entity.description)).toBe(true);
    // Icons: directory media icons mapped through, hand presets
    // and community entries carry a provider-domain favicon; only
    // entries with no homepage or endpoint fall back to initials.
    const withIcon = items.filter((i) => i.entity.icon);
    expect(withIcon.length).toBeGreaterThan(items.length * 0.95);
    expect(items.find((i) => i.entity.key === 'official.github')
      ?.entity.icon).toContain('github.com');
    expect(community.filter((i) => i.entity.icon).length)
      .toBeGreaterThan(community.length * 0.9);
    // Restricted entries read as needs_attention with the real reason;
    // unrestricted connection entries wait for authorization.
    const byKey = new Map(items.map((i) => [i.entity.key, i]));
    expect(byKey.get('official.github')?.state).toBe('pending_authorization');
    expect(byKey.get('official.google-gmail')).toMatchObject({
      state: 'needs_attention', stateReason: 'preregistered_oauth',
    });
    expect(byKey.get('official.square')).toMatchObject({
      state: 'needs_attention', stateReason: 'client_review',
    });
    expect(byKey.get('official.box')).toMatchObject({
      state: 'needs_attention', stateReason: 'admin_approval',
    });
    expect(byKey.get('official.figma-local')).toMatchObject({
      state: 'needs_attention', stateReason: 'local_app',
    });
    // Auth methods match the verified provider surface.
    const methods = (key: string) =>
      byKey.get(key)?.entity.forms.connection?.authMethods;
    expect(methods('official.supabase')).toContain('oauth-discovery');
    expect(methods('official.canva')).toEqual(['oauth-preregistered']);
    expect(methods('official.paypal')).toEqual(['token']);
    expect(byKey.get('official.paypal')?.entity.forms.protocol?.endpoint)
      .toBe('https://mcp.paypal.com/http');
    expect(methods('official.figma-local')).toEqual(['none']);
    // Non-fixed official forms: generated, tenant, self-hosted and
    // local-package entries are official but needs_attention.
    for (const [key, reason] of [
      ['official.spotify', 'preregistered_oauth'],
      ['official.wps-yundoc', 'preregistered_oauth'],
      ['official.dingtalk', 'generated_endpoint'],
      ['official.wecom', 'generated_endpoint'],
      ['official.zendesk', 'tenant_endpoint'],
      ['official.snowflake', 'tenant_endpoint'],
      ['official.databricks', 'tenant_endpoint'],
      ['official.home-assistant', 'local_app'],
      ['official.yuque', 'local_package'],
      ['official.alipay', 'local_package'],
    ] as const) {
      expect(byKey.get(key)).toMatchObject({
        state: 'needs_attention', stateReason: reason,
      });
      expect(byKey.get(key)?.entity.verified).toBe(true);
      expect(byKey.get(key)?.entity.catalogTier).toBe('official');
      expect((byKey.get(key)?.entity.setup?.steps.length ?? 0))
        .toBeGreaterThan(0);
    }
    // Certified-directory reconciliation: all 48 entries visible.
    for (const slug of ["google-drive", "google-gmail", "google-calendar", "google-sheets", "microsoft-365", "canva", "slack", "github", "notion", "google-docs", "atlassian", "figma-remote", "superpowers", "elevenlabs", "supabase", "frontend-design", "google-slides", "shopify-store", "vidiq", "vercel", "pubmed", "hubspot", "linear", "granola", "metricool", "firecrawl", "adobe-creativity", "spotify", "dropbox", "context7", "asana", "cloudflare", "indeed", "clickup", "zoom", "strava", "design-pack", "zapier", "monday", "playwright", "windsor-ai", "netlify", "small-business", "windsor-social", "buffer", "datadog", "miro", "wispr-flow"]) {
      expect(keys).toContain(`official.${slug}`);
    }
    // Skill packs are instruction-form; hosted-only entries are
    // restricted rather than fake-connectable.
    expect(byKey.get('official.superpowers')?.entity.forms.instruction)
      .toBeTruthy();
    expect(byKey.get('official.pubmed')).toMatchObject({
      state: 'needs_attention', stateReason: 'generated_endpoint',
    });
    expect(byKey.get('official.figma-remote')).toMatchObject({
      state: 'needs_attention', stateReason: 'client_review',
    });
    expect(items.length).toBe(3163);
    // Template entries cannot fake-connect with a pasted token.
    await expect(service.connectWithToken('user-1', 'official.dingtalk', {
      token: 'anything', accessTier: 'read',
    })).rejects.toThrow(/custom server/);
    await expect(service.connectWithToken('user-1', 'official.alipay', {
      token: 'anything', accessTier: 'read',
    })).rejects.toThrow(/custom server/);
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

  it('projects custom servers and skills with origin and section metadata', async () => {
    const server = {
      id: 'srv-1', name: 'Internal Tracker', description: 'Issues',
      category: 'pm', transport: 'http',
      url: 'https://tracker.example.com/mcp', approved: false,
      approvalConfig: null, status: 'online', enabled: true,
      lastCheck: new Date('2027-01-02T00:00:00Z'),
      createdAt: new Date('2027-01-01T00:00:00Z'),
      updatedAt: new Date('2027-01-02T00:00:00Z'),
    };
    const rows = {
      servers: [server],
      skills: [{
        id: 'sk-1', slug: 'mine', name: 'Mine', description: 'd',
        source: 'local', author: null, version: '1.0.0', category: null,
        tags: [], triggerKws: [], icon: null, license: null,
        compatibility: null, userId: 'user-1', isFeatured: true,
        createdAt: new Date('2027-01-01T12:00:00Z'),
        updatedAt: new Date('2027-01-02T00:00:00Z'),
      }],
    };
    const service = new ExtensionsService(
      fakePrisma(rows) as any, {} as any, oauth,
    );
    let items = await service.list('user-1');
    const custom = items.find((i) => i.entity.key === 'mcp.srv-1');
    expect(custom?.origin).toBe('custom-server');
    expect(custom?.addedAt).toBe('2027-01-01T00:00:00.000Z');
    expect(custom?.customServer).toEqual(expect.objectContaining({
      id: 'srv-1', transport: 'http', status: 'online', enabled: true,
    }));
    expect(custom?.forms).toContain('protocol');
    const skill = items.find((i) => i.entity.key === 'skill.mine');
    expect(skill?.origin).toBe('skill');
    expect(skill?.skill).toEqual({
      source: 'local', owned: true, featured: true,
    });
    expect(items.find((i) => i.entity.key === 'official.github')?.origin)
      .toBe('preset');

    // Disabling the server surfaces in the one state口径; deleting
    // the row removes the catalog entry entirely.
    server.enabled = false;
    items = await service.list('user-1');
    const disabled = items.find((i) => i.entity.key === 'mcp.srv-1');
    expect(disabled?.state).toBe('needs_attention');
    expect(disabled?.stateReason).toBe('disabled');
    rows.servers = [];
    items = await service.list('user-1');
    expect(items.some((i) => i.entity.key === 'mcp.srv-1')).toBe(false);
  });
});
