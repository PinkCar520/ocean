import { MCPOAuthService } from './mcp-oauth.service';
import { Inject, Injectable, Logger, OnModuleDestroy, Optional } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { ModuleRef } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import { createDecipheriv, createHash } from 'crypto';
import { presetByKey } from '../extensions/extension-catalog';
import { isTemplateRestriction } from '@ocean/contracts';
import { loadCatalogEntities } from '../extensions/catalog-store';
import { OAuthDiscoveryService } from '../extensions/oauth-discovery.service';
import * as os from 'os';
import * as path from 'path';
import * as fs from 'fs/promises';
import { MCPClientManager } from './mcp-client.manager';
import { MCPConfigLoader } from './mcp-config.loader';
import type { MCPServerConfig } from './mcp.types';
import { RpcGateway } from '../chat/rpc.gateway';

/** Logical tenant boundary for an MCP connection set. */
export interface MCPToolScope {
  userId: string;
  workspacePath?: string;
  /** Operator-bound inline connection, never model-supplied. */
  inlineServer?: MCPServerConfig;
  inlineSession?: InlineMcpSession;
  signal?: AbortSignal;
}

/** A durable owner marker is reserved by the fenced Worker before opening a
 * transport. Once opened, losing that process-local session is terminal:
 * do not silently recreate an external server's unknown state. */
export interface InlineMcpSession {
  runId: string;
  workerId: string;
  firstUse: boolean;
  renew: () => Promise<boolean>;
}
interface InlineSessionEntry {
  manager: MCPClientManager;
  controller: AbortController;
  ready: Promise<void>;
  timer?: NodeJS.Timeout;
  busy: boolean;
  lastUsed: number;
  closing?: Promise<void>;
}

/** Stable, path-safe cache key; different users or workspaces never share a manager. */
export function mcpScopeKey(scope: MCPToolScope): string {
  if (!scope || typeof scope.userId !== 'string' || scope.userId.length === 0 || scope.userId.length > 200) {
    throw new Error('Invalid MCP scope principal');
  }
  if (scope.workspacePath !== undefined && (typeof scope.workspacePath !== 'string' || scope.workspacePath.length > 4096)) {
    throw new Error('Invalid MCP scope workspace');
  }
  return JSON.stringify([
    scope.userId,
    scope.workspacePath ? path.resolve(scope.workspacePath) : '',
  ]);
}

/** Optional per-user environment overlay; only this file may supply credentials. */
export async function readMCPUserEnv(userHome: string): Promise<Record<string, string>> {
  const file = path.join(userHome, '.ocean', 'mcp.env.json');
  try {
    for (const directory of [userHome, path.join(userHome, '.ocean')]) {
      const info = await fs.lstat(directory);
      if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('Unsafe MCP user environment directory');
    }
    const info = await fs.lstat(file);
    if (!info.isFile() || info.isSymbolicLink() || info.size > 64 * 1024) throw new Error('Unsafe MCP user environment file');
    const handle = await fs.open(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    let parsed: unknown;
    try {
      const opened = await handle.stat();
      if (!opened.isFile() || opened.size > 64 * 1024) throw new Error('Unsafe MCP user environment file');
      parsed = JSON.parse(await handle.readFile('utf8'));
    } finally { await handle.close(); }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Invalid MCP user environment');
    const env: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (!/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(key) || typeof value !== 'string' || value.length > 8192) {
        throw new Error('Invalid MCP user environment entry');
      }
      env[key] = value;
    }
    return env;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw error;
  }
}

/** Isolated config home per logical user; never reuse the Gateway process home. */
export function mcpUserHome(scope: MCPToolScope, root?: string): string {
  const base = path.resolve(root ?? process.env.OCEAN_MCP_USER_ROOT ?? path.join(os.homedir(), '.ocean', 'mcp-users'));
  const id = createHash('sha256').update(scope.userId).digest('hex').slice(0, 32);
  return path.join(base, id);
}

/**
 * MCPClientPool
 *
 * The Gateway serves multiple logical users. A single process-wide MCP client
 * set lets one user's tools, resources and elicitation callbacks leak into
 * another user's turn. Each (userId, workspace) pair therefore owns a separate
 * MCPClientManager, config home and tool cache. The pool itself never stores
 * credentials; it only routes to the isolated manager.
 */
@Injectable()
export class MCPClientPool implements OnModuleDestroy {
  private readonly logger = new Logger(MCPClientPool.name);
  private destroyed = false;
  private readonly retiring = new Set<Promise<void>>();
  private readonly inlineSessions = new Map<string, InlineSessionEntry>();
  private readonly scopes = new Map<string, { manager: MCPClientManager; ready: Promise<void>; lastUsed: number; envVersion: string }>();

  constructor(
    private readonly configLoader: MCPConfigLoader,
    private readonly configService: ConfigService,
    private readonly moduleRef: ModuleRef,
    private readonly rpcGateway: RpcGateway,
    @Optional() private readonly oauth?: MCPOAuthService,
    @Optional() @Inject('PRISMA_CLIENT')
    private readonly prisma?: PrismaClient | null,
  ) {}

  /**
   * Connectors created in Settings live in the database, not the
   * config files (settings-configuration spec §2). They merge into
   * every scope's config (file entries win on id conflict) and
   * their fingerprint joins the scope version, so creating,
   * editing, disabling or deleting one rebuilds connections on the
   * next turn without a restart.
   */
  private async databaseServers(userId: string): Promise<MCPServerConfig[]> {
    if (!this.prisma) return [];
    try {
      const rows = await this.prisma.mCPServer.findMany({
        where: {
          enabled: true,
          OR: [{ ownerId: userId }, { ownerId: null }],
        },
      });
      return rows.flatMap((row) => {
        const transport = row.transport as MCPServerConfig['transport'];
        if (!transport || !['stdio', 'sse', 'http'].includes(transport)) return [];
        if (transport === 'stdio' && !row.command) return [];
        if ((transport === 'sse' || transport === 'http') && !row.url) {
          return [];
        }
        return [{
          id: row.id,
          name: row.name,
          description: row.description ?? undefined,
          transport,
          command: row.command ?? undefined,
          args: Array.isArray(row.args)
            ? (row.args as string[])
            : undefined,
          env: (row.env as Record<string, string> | null) ?? undefined,
          url: row.url ?? undefined,
          headers:
            (row.headers as Record<string, string> | null) ?? undefined,
          enabled: true,
          approved: row.approved,
        } satisfies MCPServerConfig];
      });
    } catch {
      // Storage unreachable: file-configured connectors keep serving.
      this.logger.warn('Database connectors could not be loaded.');
      return [];
    }
  }

  /**
   * Preset entries the user has granted join the session tool set on
   * the next turn; revoking or disabling changes the scope
   * fingerprint, so the manager rebuilds without them. Token grants
   * decrypt in-process only; OAuth grants re-register through
   * discovery after a restart when a public URL is configured.
   */
  private async grantedPresetServers(
    userId: string,
  ): Promise<MCPServerConfig[]> {
    if (!this.prisma) return [];
    try {
      const grants = await (this.prisma as any).extensionGrant.findMany({
        where: { userId, status: 'active' },
      });
      const installs = await (this.prisma as any).extensionInstall.findMany({
        where: { userId },
      });
      const disabled = new Set(
        installs.filter((i: any) => !i.enabled).map((i: any) => i.extensionKey),
      );
      const catalogByKey = new Map(
        (await loadCatalogEntities(this.prisma))
          .map((entity) => [entity.key, entity]),
      );
      const servers: MCPServerConfig[] = [];
      for (const grant of grants) {
       try {
        // Official presets and community catalog entries inject
        // through the same granted-connector path.
        const preset = presetByKey(grant.extensionKey)
          ?? catalogByKey.get(grant.extensionKey);
        const endpoint = preset?.forms.protocol?.endpoint;
        if (!preset || !endpoint || disabled.has(grant.extensionKey)) continue;
        if (preset.health === 'offline') continue;
        // Template/generated/local-package entries never inject:
        // their catalog endpoint is not a real server address.
        if (isTemplateRestriction(preset.setup?.restriction)) continue;
        const headers: Record<string, string> = {};
        let tokenQuery: { name: string; value: string } | undefined;
        if (grant.authMethod === 'token' && grant.tokenCiphertext) {
          const key = Buffer.from(
            process.env.OCEAN_MCP_OAUTH_KEY ?? '', 'base64',
          );
          if (key.length !== 32) continue;
          const bytes = Buffer.from(grant.tokenCiphertext, 'base64');
          const decipher = createDecipheriv(
            'aes-256-gcm', key, bytes.subarray(0, 12),
          );
          decipher.setAuthTag(bytes.subarray(12, 28));
          const token = Buffer.concat([
            decipher.update(bytes.subarray(28)),
            decipher.final(),
          ]).toString('utf8');
          const placement = preset.forms.connection?.tokenPlacement;
          if (placement?.kind === 'query') {
            tokenQuery = { name: placement.name, value: token };
          } else if (placement?.kind === 'header') {
            headers[placement.name.toLowerCase()] = token;
          } else {
            headers.authorization = `Bearer ${token}`;
          }
        } else if (grant.authMethod === 'none') {
          // Public endpoint: no credential to inject.
        } else if (grant.authMethod === 'oauth-preregistered') {
          if (!this.oauth?.isRegistered(grant.extensionKey)) continue;
        } else if (grant.authMethod === 'oauth-discovery') {
          if (!this.oauth?.isRegistered(grant.extensionKey)) {
            const origin = process.env.OCEAN_PUBLIC_URL;
            if (!origin || !this.oauth) continue;
            const discovery = new OAuthDiscoveryService();
            const discovered = await discovery.discover(endpoint);
            const client = await discovery.registerClient({
              discovered,
              redirectUri: `${origin}/api/mcp-oauth/callback`,
              clientMetadataUrl:
                `${origin}/api/extensions/oauth/client-metadata.json`,
            });
            this.oauth.registerDynamicServer(grant.extensionKey, {
              serverUrl: discovered.resource,
              authorizationUrl: discovered.authorizationUrl,
              tokenUrl: discovered.tokenUrl,
              redirectUri: `${origin}/api/mcp-oauth/callback`,
              clientId: client.clientId,
              clientSecret: client.clientSecret,
              scope: discovered.scopes.join(' ') || undefined,
            });
          }
        } else {
          continue;
        }
        const tier = grant.accessTier as 'read' | 'write' | 'action';
        const extra = preset.forms.protocol?.endpoints ?? [];
        // Read tier uses a declared read-only endpoint when present;
        // multi-endpoint entries inject each endpoint under one key.
        const readOnly = extra.find((e) => e.url.endsWith('/readonly'));
        const urls = tier === 'read' && readOnly
          ? [readOnly.url]
          : extra.length > 1
            ? extra.map((e) => e.url)
            : [endpoint];
        urls.forEach((rawUrl, index) => {
          let url = rawUrl;
          if (tokenQuery) {
            const parsed = new URL(rawUrl);
            parsed.searchParams.set(tokenQuery.name, tokenQuery.value);
            url = parsed.toString();
          }
          servers.push({
            id: urls.length > 1 ? `${grant.extensionKey}.${index}` : grant.extensionKey,
            name: preset.name.en,
            description: preset.summary.en,
            transport: preset.forms.protocol?.transport === 'sse'
              ? 'sse' : 'http',
            url,
            headers: Object.keys(headers).length ? headers : undefined,
            enabled: true,
            approved: true,
            accessTier: tier,
          });
        });
       } catch (error) {
         this.logger.warn(
           `Granted connector "${grant.extensionKey}" skipped (${error instanceof Error ? error.message : 'unknown error'}). Other connectors are unaffected.`,
         );
       }
      }
      return servers;
    } catch (error) {
      this.logger.warn(
        `Granted preset connectors could not be loaded (${error instanceof Error ? error.message : 'unknown error'}).`,
      );
      return [];
    }
  }

  private assertActive(): void {
    if (this.destroyed) throw new Error('MCP pool is shutting down');
  }

  private retire(entry: { ready: Promise<void>; manager: MCPClientManager }): Promise<void> {
    const cleanup = (async () => {
      try { await entry.ready; } catch { /* initialization failure already surfaced */ }
      await entry.manager.dispose();
    })();
    this.retiring.add(cleanup);
    void cleanup.then(() => this.retiring.delete(cleanup), () => this.retiring.delete(cleanup));
    return cleanup;
  }

  protected createManager(): MCPClientManager {
    return new MCPClientManager(this.configService, this.moduleRef, this.rpcGateway);
  }

  private closeInline(key: string, entry: InlineSessionEntry): Promise<void> {
    if (entry.closing) return entry.closing;
    if (this.inlineSessions.get(key) === entry) this.inlineSessions.delete(key);
    if (entry.timer) clearInterval(entry.timer);
    entry.controller.abort(new Error('Inline MCP session closed'));
    entry.closing = (async () => {
      try { await entry.ready; } catch { /* original initialization failure */ }
      await entry.manager.dispose();
    })();
    return entry.closing;
  }

  private async withInlineSession<T>(scope: MCPToolScope, server: string, operation: (manager: MCPClientManager) => Promise<T>): Promise<T> {
    const session = scope.inlineSession!;
    const key = JSON.stringify([scope.userId, session.runId, session.workerId, server]);
    let entry = this.inlineSessions.get(key);
    if (session.firstUse) {
      if (entry || this.inlineSessions.size >= 64) throw new Error('Inline MCP session capacity or identity conflict');
      if (!await session.renew()) throw new Error('Inline MCP ownership lost');
      this.assertActive();
      if (this.inlineSessions.has(key) || this.inlineSessions.size >= 64) throw new Error('Inline MCP session capacity or identity conflict');
      scope.signal?.throwIfAborted();
      const manager = this.createManager();
      const controller = new AbortController();
      const created: InlineSessionEntry = { manager, controller, ready: Promise.resolve(), busy: false, lastUsed: Date.now() };
      const config = structuredClone(scope.inlineServer!);
      created.ready = Promise.resolve().then(() => manager.connectServer(config, controller.signal));
      this.inlineSessions.set(key, created);
      entry = created;
      let checking = false;
      created.timer = setInterval(async () => {
        if (checking || created.closing) return;
        checking = true;
        try {
          if ((!created.busy && Date.now() - created.lastUsed > 15 * 60_000) || !await session.renew())
            await this.closeInline(key, created);
        } catch { await this.closeInline(key, created).catch(() => undefined); }
        finally { checking = false; }
      }, 5_000);
      created.timer.unref();
    }
    if (!entry || entry.closing || entry.busy) throw new Error('Inline MCP session lost or busy; start a new child Run');
    const active = entry;
    active.busy = true;
    const abort = () => { void this.closeInline(key, active).catch(() => undefined); };
    scope.signal?.addEventListener('abort', abort, { once: true });
    try {
      scope.signal?.throwIfAborted();
      await active.ready;
      if (!await session.renew()) throw new Error('Inline MCP ownership lost');
      scope.signal?.throwIfAborted();
      active.controller.signal.throwIfAborted();
      const result = await operation(active.manager);
      scope.signal?.throwIfAborted();
      active.controller.signal.throwIfAborted();
      if (!await session.renew()) throw new Error('Inline MCP ownership lost');
      scope.signal?.throwIfAborted();
      active.controller.signal.throwIfAborted();
      return result;
    } catch (error) {
      await this.closeInline(key, active);
      throw error;
    } finally {
      scope.signal?.removeEventListener('abort', abort);
      active.lastUsed = Date.now(); active.busy = false;
    }
  }

  /** Never put an inline connection in a shared tenant cache. A new Worker
   * delivery can reestablish its approved config, but cannot replay a tool
   * invocation whose durable claim has an unknown outcome. */
  private async withServer<T>(scope: MCPToolScope, server: string, operation: (manager: MCPClientManager) => Promise<T>): Promise<T> {
    this.assertActive();
    if (!scope.inlineServer) return operation(await this.managerFor(scope));
    mcpScopeKey(scope);
    if (scope.inlineServer.id !== server) throw new Error('Inline MCP target mismatch');
    scope.signal?.throwIfAborted();
    if (scope.inlineSession) return this.withInlineSession(scope, server, operation);
    const manager = this.createManager();
    const config = structuredClone(scope.inlineServer);
    const abort = () => { void manager.dispose().catch(() => undefined); };
    scope.signal?.addEventListener('abort', abort, { once: true });
    try {
      // The operator supplied the config and Worker already checked exact
      // approval/revision. Do not reuse a tenant connection or its OAuth token.
      await manager.connectServer(config, scope.signal);
      scope.signal?.throwIfAborted();
      const result = await operation(manager);
      scope.signal?.throwIfAborted();
      return result;
    } finally {
      scope.signal?.removeEventListener('abort', abort);
      await manager.dispose();
    }
  }

  /** Lazily initialize the tenant's config and return only its tools. */
  async getAITools(scope: MCPToolScope): Promise<Record<string, any>> {
    return (await this.managerFor(scope)).getAITools();
  }

  async listServerTools(scope: MCPToolScope, server: string, cursor?: string) {
    return this.withServer(scope, server, manager => manager.listServerTools(server, cursor));
  }

  async callServerTool(scope: MCPToolScope, server: string, name: string, args: Record<string, unknown>) {
    return this.withServer(scope, server, manager => manager.callServerTool(server, name, args));
  }

  async listServerPrompts(scope: MCPToolScope, server: string, cursor?: string) {
    return this.withServer(scope, server, manager => manager.listServerPrompts(server, cursor));
  }

  async getServerPrompt(scope: MCPToolScope, server: string, name: string, args: Record<string, string>) {
    return this.withServer(scope, server, manager => manager.getServerPrompt(server, name, args));
  }

  async listServerResources(scope: MCPToolScope, server: string, cursor?: string) {
    return this.withServer(scope, server, manager => manager.listServerResources(server, cursor));
  }

  async listServerResourceTemplates(scope: MCPToolScope, server: string, cursor?: string) {
    return this.withServer(scope, server, manager => manager.listServerResourceTemplates(server, cursor));
  }

  async readServerResource(scope: MCPToolScope, server: string, uri: string) {
    return this.withServer(scope, server, manager => manager.readServerResource(server, uri));
  }

  private async managerFor(scope: MCPToolScope): Promise<MCPClientManager> {
    this.assertActive();
    const key = mcpScopeKey(scope);
    const userHome = mcpUserHome(scope);
    // Read before cache reuse so atomic replacement/removal revokes old credentials.
    const env = await readMCPUserEnv(userHome);
    this.assertActive();
    const databaseServers = [
      ...await this.databaseServers(scope.userId),
      ...await this.grantedPresetServers(scope.userId),
    ];
    const envVersion = createHash('sha256').update(JSON.stringify([
      Object.entries(env).sort(([a], [b]) => a.localeCompare(b)),
      databaseServers,
    ])).digest('hex');
    let entry = this.scopes.get(key);
    let retired: typeof entry;
    if (entry && entry.envVersion !== envVersion) {
      retired = entry;
      this.scopes.delete(key);
      entry = undefined;
    }
    if (!entry) {
      const limit = Number(process.env.MCP_SCOPE_LIMIT ?? 64);
      if (Number.isSafeInteger(limit) && limit > 0 && this.scopes.size >= limit) {
        const oldest = [...this.scopes.entries()].sort((a, b) => a[1].lastUsed - b[1].lastUsed)[0];
        if (oldest) {
          this.scopes.delete(oldest[0]);
          void this.retire(oldest[1]).catch(() => this.logger.warn('MCP scope disposal failed'));
        }
      }
      const manager = this.createManager();
      // Reserve the scope before the first await so concurrent callers share
      // one manager instead of racing to create duplicates.
      const created = {
        manager,
        envVersion,
        lastUsed: Date.now(),
        ready: Promise.resolve().then(async () => {
          if (retired) {
            await this.retire(retired);
          }
          const config = this.configLoader.loadConfig(scope.workspacePath, {
            userHome,
            includeLocal: false,
            env,
            envFallback: process.env.OCEAN_MCP_ENV_FALLBACK === '1',
          });
          const fileIds = new Set(config.mcpServers.map((server) => server.id));
          config.mcpServers.push(
            ...databaseServers.filter((server) => !fileIds.has(server.id)),
          );
          // One connector's broken OAuth registration (URL binding
          // mismatch, unsafe endpoint) must not take down the whole
          // pool: skip that connector, keep the rest serving. It is
          // dropped rather than connected without its token.
          config.mcpServers = config.mcpServers.filter((server) => {
            if (!server.url || (server.transport !== 'http' && server.transport !== 'sse')) {
              return true;
            }
            try {
              server.oauthFetch = this.oauth?.transportFetch(
                scope.userId,
                server.id,
                server.url,
              );
              return true;
            } catch (error) {
              this.logger.warn(
                `Connector "${server.id}" skipped: OAuth configuration is invalid (${error instanceof Error ? error.message : 'unknown error'}). Other connectors are unaffected.`,
              );
              return false;
            }
          });
          await manager.initialize(config as any);
        }),
      };
      entry = created;
      this.scopes.set(key, created);
      created.ready.catch((error) => {
        if (this.scopes.get(key) === created) {
          this.scopes.delete(key);
          void this.retire(created).catch(() => this.logger.warn('MCP scope disposal failed'));
        }
        this.logger.warn(`MCP scope initialization failed: ${error instanceof Error ? error.message : 'unknown error'}`);
      });
    }
    entry.lastUsed = Date.now();
    await entry.ready;
    this.assertActive();
    if (this.scopes.get(key) !== entry) throw new Error('MCP scope was retired during initialization');
    return entry.manager;
  }

  /** Drop all tenant managers; the next request reloads config fresh. */
  async invalidateAll(): Promise<void> {
    await Promise.allSettled([...this.inlineSessions.entries()].map(([key, entry]) => this.closeInline(key, entry)));
    const entries = [...this.scopes.values()];
    this.scopes.clear();
    await Promise.allSettled(entries.map(entry => this.retire(entry)));
    await Promise.allSettled([...this.retiring]);
  }

  async onModuleDestroy(): Promise<void> {
    this.destroyed = true;
    await this.invalidateAll();
  }
}
