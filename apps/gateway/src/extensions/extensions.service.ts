import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { createCipheriv, randomBytes } from 'node:crypto';
import {
  deriveExtensionUserState,
  extensionEntitySchema,
  isTemplateRestriction,
  type ExtensionAccessTier,
  type ExtensionEntity,
} from '@ocean/contracts';
import { PRESET_EXTENSIONS, presetByKey , faviconFor } from './extension-catalog';
import {
  loadCatalogEntities, snapshotMeta, syncCatalog,
  type CatalogSyncReport,
} from './catalog-store';
import { OAuthDiscoveryService } from './oauth-discovery.service';
import { MCPOAuthService } from '../mcp/mcp-oauth.service';

/**
 * Unified extension directory. Presets, registry skills and protocol
 * servers project into one entity shape with one identity key and
 * one per-user state; grants and installs are keyed by that identity
 * regardless of which forms an entry carries.
 */

export interface ExtensionListItem {
  entity: ExtensionEntity;
  forms: string[];
  state: string;
  stateReason?: string;
  /** Where the entry comes from; drives catalog sections. */
  origin: 'preset' | 'catalog' | 'skill' | 'custom-server';
  /** When the entry joined the catalog (ISO); latest-section order. */
  addedAt: string;
  skill?: { source: string; owned: boolean; featured: boolean };
  customServer?: {
    id: string;
    transport: string;
    status: string;
    enabled: boolean;
    lastCheck?: string;
    /** True when the current user owns (and may manage) the entry. */
    owned: boolean;
  };
  grant?: {
    accountLabel?: string;
    accessTier: string;
    status: string;
    authMethod: string;
    tokenHint?: string;
    expiresAt?: string;
  };
  install?: { enabled: boolean; health: string; syncState: string };
  /** Origin record id for form-specific actions (skill install). */
  sourceId?: string;
}

function localized(value: string) {
  return { 'zh-CN': value, en: value };
}

@Injectable()
export class ExtensionsService {
  constructor(
    @Inject('PRISMA_CLIENT') private readonly prisma: any,
    private readonly discovery: OAuthDiscoveryService,
    private readonly oauth: MCPOAuthService,
  ) {}

  private skillEntity(skill: any): ExtensionEntity {
    return extensionEntitySchema.parse({
      key: `skill.${skill.slug}`,
      name: localized(skill.name),
      summary: localized(skill.description ?? skill.name),
      icon: skill.icon ?? undefined,
      publisher: skill.author ?? 'Ocean',
      verified: skill.source === 'internal',
      license: skill.license ?? undefined,
      keywords: skill.tags ?? [],
      purpose: localized(skill.description ?? skill.name),
      version: skill.version ?? '0.0.0',
      category: skill.category ?? undefined,
      permissions: {
        dataScopes: [], read: [], write: [], actions: [], networkDomains: [],
      },
      forms: {
        instruction: {
          content: skill.description ?? skill.name,
          triggers: skill.triggerKws ?? [],
          parameters: [],
          applicablePaths: [],
          compatibility: skill.compatibility ?? undefined,
        },
        distribution: {
          source: skill.source === 'local' ? 'local-directory' : 'remote',
          packageRef: skill.slug,
          components: ['instruction'],
        },
      },
      updatedAt: new Date(skill.updatedAt).toISOString(),
    });
  }

  private serverEntity(server: any, userId?: string): ExtensionEntity {
    const transport = server.transport === 'http'
      ? 'streamable-http'
      : server.transport;
    const approval = server.approvalConfig ?? {};
    return extensionEntitySchema.parse({
      key: `mcp.${server.id}`,
      name: localized(server.name),
      summary: localized(server.description ?? server.name),
      icon: faviconFor(server.url),
      publisher: 'Ocean',
      verified: server.approved === true,
      keywords: [],
      purpose: localized(server.description ?? server.name),
      version: '0.0.0',
      category: server.category ?? undefined,
      permissions: {
        dataScopes: [], read: [], write: [], actions: [],
        networkDomains: server.url ? [new URL(server.url).hostname] : [],
      },
      forms: {
        protocol: {
          transport,
          endpoint: server.url
            ? (server.ownerId === userId || !server.ownerId && false
              ? server.url : new URL(server.url).origin)
            : undefined,
          command: undefined,
          args: [],
          endpoints: [],
          tools: [],
          approval: {
            allowedTools: approval.allowedTools ?? [],
            approvalTools: approval.approvalTools ?? [],
            deniedTools: approval.disallowedTools ?? [],
          },
        },
        ...(server.url
          ? {
              connection: {
                accountLabel: localized(`${server.name} account`),
                authMethods: ['oauth-discovery', 'oauth-preregistered', 'token'],
                scopes: [],
                accessTiers: ['read', 'write', 'action'],
              },
            }
          : {}),
      },
      updatedAt: new Date(server.updatedAt).toISOString(),
    });
  }

  async list(userId: string, query?: {
    q?: string; form?: string; state?: string; category?: string;
  }): Promise<ExtensionListItem[]> {
    const [skills, servers, grants, installs, skillInstalls, catalog] =
      await Promise.all([
        this.prisma.skill.findMany({ where: { OR: [{ isPublic: true }, { userId }] }, orderBy: { updatedAt: 'desc' } }),
        this.prisma.mCPServer.findMany({
          where: { OR: [{ ownerId: userId }, { ownerId: null }] },
          orderBy: { updatedAt: 'desc' },
        }),
        this.prisma.extensionGrant.findMany({ where: { userId } }),
        this.prisma.extensionInstall.findMany({ where: { userId } }),
        this.prisma.skillInstallation.findMany({ where: { userId } }),
        loadCatalogEntities(this.prisma),
      ]);
    // Reconcile pending discovery grants with the shared OAuth token
    // store: callback completion activates the grant on next read, so
    // the state the user sees is the state sessions will use.
    for (const grant of grants) {
      if (grant.status === 'failed'
        && grant.failureReason === 'authorization_pending'
        && (grant.authMethod === 'oauth-discovery'
          || grant.authMethod === 'oauth-preregistered')) {
        const status = await this.oauth.status(userId, grant.extensionKey)
          .catch(() => undefined);
        if (status?.connected) {
          grant.status = 'active';
          grant.failureReason = null;
          await this.markOAuthConnected(userId, grant.extensionKey);
        }
      }
      // Reverse reconciliation: an active OAuth grant whose client
      // registration vanished or whose token expired is not usable;
      // surface needs_attention instead of a false authorized state.
      if (grant.status === 'active'
        && (grant.authMethod === 'oauth-discovery'
          || grant.authMethod === 'oauth-preregistered')) {
        const status = await this.oauth.status(userId, grant.extensionKey)
          .catch(() => undefined);
        if (!status?.connected) {
          grant.status = 'failed';
          grant.failureReason = status?.expired
            ? 'authorization_expired' : 'authorization_missing';
        }
      }
    }
    const grantByKey = new Map<string, any>(grants.map((g: any) => [g.extensionKey, g]));
    const installByKey = new Map<string, any>(
      installs.map((i: any) => [i.extensionKey, i]),
    );
    const installedSkillIds = new Set(
      skillInstalls
        .filter((i: any) => i.status === 'active')
        .map((i: any) => i.skillId),
    );

    const project = (rows: any[], fn: (row: any) => ExtensionEntity) =>
      rows.flatMap((row) => {
        try { return [{ entity: fn(row), row }]; } catch { return []; }
      });
    const entries: Array<{
      entity: ExtensionEntity;
      origin: ExtensionListItem['origin'];
      row?: any;
    }> = [
      ...PRESET_EXTENSIONS.map((entity) => ({ entity, origin: 'preset' as const })),
      ...catalog.map((entity) => ({ entity, origin: 'catalog' as const })),
      ...project(skills, (s: any) => this.skillEntity(s))
        .map(({ entity, row }) => ({ entity, origin: 'skill' as const, row })),
      ...project(servers, (s: any) => this.serverEntity(s, userId))
        .map(({ entity, row }) => ({
          entity, origin: 'custom-server' as const, row,
        })),
    ];

    const items = entries.map(({ entity, origin, row }) => {
      const grant = grantByKey.get(entity.key);
      const install = installByKey.get(entity.key);
      const skillId = entity.key.startsWith('skill.')
        ? skills.find((s: any) => `skill.${s.slug}` === entity.key)?.id
        : undefined;
      const derived = deriveExtensionUserState({
        entity,
        grant: grant
          ? {
              extensionKey: entity.key,
              userId,
              accessTier: grant.accessTier,
              scopes: grant.scopes ?? [],
              status: grant.status,
              failureReason: grant.failureReason ?? undefined,
              expiresAt: grant.expiresAt?.toISOString(),
              grantedAt: grant.grantedAt.toISOString(),
            }
          : skillId && installedSkillIds.has(skillId)
            ? {
                extensionKey: entity.key,
                userId,
                accessTier: 'read' as const,
                scopes: [],
                status: 'active' as const,
                grantedAt: new Date(0).toISOString(),
              }
            : undefined,
        install: install
          ? {
              extensionKey: entity.key,
              enabled: install.enabled,
              health: install.health,
              syncState: install.syncState,
            }
          : undefined,
      });
      // A disabled custom server is unavailable in sessions; say so
      // in the one state口径 instead of reading as merely unlockable.
      const serverDisabled = origin === 'custom-server' && row?.enabled === false;
      const catalogOffline = origin === 'catalog'
        && (entity.health === 'offline' || entity.health === 'degraded')
        && derived.state !== 'authorized';
      return {
        entity,
        forms: Object.keys(entity.forms),
        state: serverDisabled || catalogOffline
          ? 'needs_attention' : derived.state,
        stateReason: serverDisabled
          ? 'disabled'
          : catalogOffline ? 'connection_failed' : derived.reason,
        origin,
        addedAt: row?.createdAt
          ? new Date(row.createdAt).toISOString()
          : entity.updatedAt,
        skill: origin === 'skill' && row
          ? {
              source: row.source ?? 'internal',
              owned: row.userId === userId,
              featured: row.isFeatured === true,
            }
          : undefined,
        customServer: origin === 'custom-server' && row
          ? {
              id: row.id,
              transport: row.transport,
              status: row.status ?? 'unknown',
              enabled: row.enabled !== false,
              owned: row.ownerId === userId,
              lastCheck: row.lastCheck
                ? new Date(row.lastCheck).toISOString()
                : undefined,
            }
          : undefined,
        grant: grant
          ? {
              accountLabel: grant.accountLabel ?? undefined,
              accessTier: grant.accessTier,
              status: grant.status,
              authMethod: grant.authMethod,
              tokenHint: grant.tokenHint ?? undefined,
              expiresAt: grant.expiresAt?.toISOString(),
            }
          : undefined,
        sourceId: skillId,
        install: install
          ? {
              enabled: install.enabled,
              health: install.health,
              syncState: install.syncState,
            }
          : undefined,
      } satisfies ExtensionListItem;
    });

    const q = query?.q?.trim().toLowerCase();
    return items.filter((item) => {
      if (query?.form && !item.forms.includes(query.form)) return false;
      if (query?.state && item.state !== query.state) return false;
      if (query?.category && item.entity.category !== query.category) {
        return false;
      }
      if (!q) return true;
      const haystack = [
        item.entity.key,
        item.entity.name['zh-CN'],
        item.entity.name.en,
        item.entity.summary['zh-CN'],
        item.entity.summary.en,
        ...item.entity.keywords,
      ].join(' ').toLowerCase();
      return haystack.includes(q);
    });
  }

  async detail(userId: string, key: string): Promise<ExtensionListItem> {
    const items = await this.list(userId);
    const item = items.find((entry) => entry.entity.key === key);
    if (!item) throw new NotFoundException('Extension not found');
    return item;
  }

  private assertTier(item: { entity: ExtensionEntity }, tier?: ExtensionAccessTier) {
    const tiers = item.entity.forms.connection?.accessTiers ?? ['read'];
    if (tier && !tiers.includes(tier)) {
      throw new BadRequestException(
        `Access tier ${tier} is not offered by this extension`,
      );
    }
  }

  private async audit(
    userId: string, key: string, action: string, detail?: string,
  ) {
    await this.prisma.extensionAudit.create({
      data: { extensionKey: key, userId, action, detail },
    });
  }

  private encryptToken(token: string): { ciphertext: string; hint: string } {
    const key = Buffer.from(process.env.OCEAN_MCP_OAUTH_KEY ?? '', 'base64');
    if (key.length !== 32) {
      throw new BadRequestException(
        'Token storage requires OCEAN_MCP_OAUTH_KEY (32-byte base64); refusing plaintext storage.',
      );
    }
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    const ciphertext = Buffer.concat([
      cipher.update(token, 'utf8'),
      cipher.final(),
    ]);
    return {
      ciphertext: Buffer.concat([iv, cipher.getAuthTag(), ciphertext])
        .toString('base64'),
      hint: token.slice(-4),
    };
  }

  async connectWithToken(
    userId: string,
    key: string,
    input: {
      token: string;
      accountLabel?: string;
      accessTier?: ExtensionAccessTier;
    },
  ) {
    const item = await this.detail(userId, key);
    this.assertTier(item, input.accessTier);
    if (!item.entity.forms.connection) {
      throw new BadRequestException('Extension has no connection form');
    }
    if (isTemplateRestriction(item.entity.setup?.restriction)) {
      throw new BadRequestException(
        'This entry connects through your own generated or tenant URL as a custom server, or its local package; it cannot connect directly.',
      );
    }
    if (!item.entity.forms.connection.authMethods.includes('token')) {
      throw new BadRequestException('Extension does not accept token connection');
    }
    if (!input.token || input.token.length > 8192 || /[\r\n\0]/.test(input.token)) {
      throw new BadRequestException('Invalid token');
    }
    const { ciphertext, hint } = this.encryptToken(input.token);
    const grant = await this.prisma.extensionGrant.upsert({
      where: { extensionKey_userId: { extensionKey: key, userId } },
      create: {
        extensionKey: key,
        userId,
        accountLabel: input.accountLabel,
        accessTier: input.accessTier ?? 'read',
        scopes: [],
        status: 'active',
        authMethod: 'token',
        tokenCiphertext: ciphertext,
        tokenHint: hint,
      },
      update: {
        accountLabel: input.accountLabel,
        accessTier: input.accessTier ?? 'read',
        status: 'active',
        failureReason: null,
        authMethod: 'token',
        tokenCiphertext: ciphertext,
        tokenHint: hint,
        revokedAt: null,
        grantedAt: new Date(),
      },
    });
    await this.audit(userId, key, 'grant', 'token');
    return { connected: true, tokenHint: grant.tokenHint };
  }

  /** Public endpoint connect: no credential, grant records opt-in. */
  async connectPublic(
    userId: string,
    key: string,
    input: { accessTier?: ExtensionAccessTier },
  ) {
    const item = await this.detail(userId, key);
    this.assertTier(item, input.accessTier);
    if (!item.entity.forms.connection?.authMethods.includes('none')
      || item.entity.setup?.restriction) {
      // Restricted entries (e.g. a local companion app that is not
      // wired yet) must never read as connected.
      throw new BadRequestException('Extension is not a public endpoint');
    }
    await this.prisma.extensionGrant.upsert({
      where: { extensionKey_userId: { extensionKey: key, userId } },
      create: {
        extensionKey: key, userId,
        accessTier: input.accessTier ?? 'read', scopes: [],
        status: 'active', authMethod: 'none',
      },
      update: {
        accessTier: input.accessTier ?? 'read',
        status: 'active', failureReason: null,
        authMethod: 'none', tokenCiphertext: null, tokenHint: null,
        revokedAt: null, grantedAt: new Date(),
      },
    });
    await this.audit(userId, key, 'grant', 'public');
    return { connected: true };
  }

  /**
   * Discovery-based connect: discover, register a client (CIMD or
   * DCR), hand the flow to the shared OAuth service, and record the
   * pending grant. The grant becomes active on callback completion
   * via markOAuthConnected.
   */
  async connectWithOAuth(
    userId: string,
    key: string,
    input: { redirectUri: string; clientMetadataUrl?: string; accessTier?: ExtensionAccessTier },
  ) {
    const item = await this.detail(userId, key);
    this.assertTier(item, input.accessTier);
    if (isTemplateRestriction(item.entity.setup?.restriction)) {
      throw new BadRequestException(
        'This entry connects through your own generated or tenant URL as a custom server, or its local package; it cannot connect directly.',
      );
    }
    const endpoint = item.entity.forms.protocol?.endpoint;
    if (!endpoint || !item.entity.forms.connection) {
      throw new BadRequestException('Extension has no remote connection form');
    }
    const methods = item.entity.forms.connection.authMethods;
    if (methods.includes('oauth-preregistered')
      && !methods.includes('oauth-discovery')) {
      if (!this.oauth.isRegistered(key)) {
        throw new BadRequestException(
          'Pre-registered OAuth client is not configured for this extension; configure it in the deployment environment first.',
        );
      }
      await this.prisma.extensionGrant.upsert({
        where: { extensionKey_userId: { extensionKey: key, userId } },
        create: {
          extensionKey: key, userId,
          accessTier: input.accessTier ?? 'read', scopes: [],
          status: 'failed', failureReason: 'authorization_pending',
          authMethod: 'oauth-preregistered',
        },
        update: item.state === 'authorized'
          ? { accessTier: input.accessTier ?? 'read' }
          : {
              accessTier: input.accessTier ?? 'read',
              status: 'failed', failureReason: 'authorization_pending',
              authMethod: 'oauth-preregistered', revokedAt: null,
            },
      });
      await this.audit(userId, key, 'grant', 'oauth-preregistered-started');
      const { authorizationUrl } = await this.oauth.authorize(userId, key);
      return { authorizationUrl, method: 'preregistered' as const };
    }
    if (!methods.includes('oauth-discovery')) {
      throw new BadRequestException('Extension does not accept OAuth connection');
    }
    if (this.oauth.isRegistered(key)) {
      await this.prisma.extensionGrant.upsert({
        where: { extensionKey_userId: { extensionKey: key, userId } },
        create: {
          extensionKey: key, userId,
          accessTier: input.accessTier ?? 'read', scopes: [],
          status: 'failed', failureReason: 'authorization_pending',
          authMethod: 'oauth-preregistered',
        },
        update: item.state === 'authorized'
          ? { accessTier: input.accessTier ?? 'read' }
          : {
              accessTier: input.accessTier ?? 'read',
              status: 'failed', failureReason: 'authorization_pending',
              authMethod: 'oauth-preregistered', revokedAt: null,
            },
      });
      const { authorizationUrl } = await this.oauth.authorize(userId, key);
      return { authorizationUrl, method: 'registered' as const };
    }
    const discovered = await this.discovery.discover(endpoint);
    const client = await this.discovery.registerClient({
      discovered,
      redirectUri: input.redirectUri,
      clientMetadataUrl: input.clientMetadataUrl,
    });
    this.oauth.registerDynamicServer(
      key.startsWith('mcp.') ? key.slice(4) : key, {
      serverUrl: discovered.resource,
      authorizationUrl: discovered.authorizationUrl,
      tokenUrl: discovered.tokenUrl,
      redirectUri: input.redirectUri,
      clientId: client.clientId,
      clientSecret: client.clientSecret,
      scope: discovered.scopes.join(' ') || undefined,
    });
    await this.prisma.extensionGrant.upsert({
      where: { extensionKey_userId: { extensionKey: key, userId } },
      create: {
        extensionKey: key,
        userId,
        accessTier: input.accessTier ?? 'read',
        scopes: discovered.scopes,
        status: 'failed',
        failureReason: 'authorization_pending',
        authMethod: 'oauth-discovery',
      },
      update: item.state === 'authorized'
        ? { accessTier: input.accessTier ?? 'read', scopes: discovered.scopes }
        : {
            accessTier: input.accessTier ?? 'read',
            scopes: discovered.scopes,
            status: 'failed',
            failureReason: 'authorization_pending',
            authMethod: 'oauth-discovery',
            revokedAt: null,
          },
    });
    await this.audit(userId, key, 'grant', `oauth-${client.method}-started`);
    const { authorizationUrl } = await this.oauth.authorize(userId, key);
    return { authorizationUrl, method: client.method };
  }

  async markOAuthConnected(userId: string, key: string) {
    await this.prisma.extensionGrant.updateMany({
      where: { extensionKey: key, userId },
      data: {
        status: 'active',
        failureReason: null,
        grantedAt: new Date(),
        revokedAt: null,
      },
    });
    await this.audit(userId, key, 'grant', 'oauth-connected');
  }

  async revoke(userId: string, key: string) {
    await this.detail(userId, key);
    await this.oauth.disconnect(userId, key);
    await this.prisma.extensionGrant.updateMany({
      where: { extensionKey: key, userId },
      data: {
        status: 'revoked',
        tokenCiphertext: null,
        tokenHint: null,
        revokedAt: new Date(),
      },
    });
    await this.audit(userId, key, 'revoke');
    return { connected: false };
  }

  async setInstall(
    userId: string,
    key: string,
    input: { enabled: boolean; installedVersion?: string },
  ) {
    const item = await this.detail(userId, key);
    const install = await this.prisma.extensionInstall.upsert({
      where: { extensionKey_userId: { extensionKey: key, userId } },
      create: {
        extensionKey: key,
        userId,
        enabled: input.enabled,
        installedVersion: input.installedVersion ?? item.entity.version,
      },
      update: {
        enabled: input.enabled,
        installedVersion: input.installedVersion ?? item.entity.version,
      },
    });
    await this.audit(
      userId, key, input.enabled ? 'enable' : 'disable',
    );
    return {
      enabled: install.enabled,
      installedVersion: install.installedVersion,
    };
  }

  private catalogSyncing = false;
  async syncCatalog(userId?: string): Promise<CatalogSyncReport> {
    if (this.catalogSyncing) {
      throw new BadRequestException('Catalog sync already in progress');
    }
    this.catalogSyncing = true;
    try {
      const report = await syncCatalog(this.prisma);
      if (userId) {
        await this.audit(userId, 'catalog', 'sync',
          `${report.communityCount} community entries`);
      }
      return report;
    } finally {
      this.catalogSyncing = false;
    }
  }

  catalogStatus() {
    return {
      ...snapshotMeta(),
      presetCount: PRESET_EXTENSIONS.length,
    };
  }

  presetKeys(): string[] {
    return PRESET_EXTENSIONS.map((entry) => entry.key);
  }

  isPreset(key: string): boolean {
    return presetByKey(key) !== undefined;
  }
}
