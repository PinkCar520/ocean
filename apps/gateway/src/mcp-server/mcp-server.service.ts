import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { Inject } from '@nestjs/common';
import {
  CONNECTOR_ENV_PREFIX,
  connectorChildEnv,
  disallowedConnectorEnvName,
  expandConnectorEnv,
  expandConnectorEnvMap,
} from '../mcp/connector-env';
import { MCPOAuthService } from '../mcp/mcp-oauth.service';
import {
  assertOutboundUrlAllowed,
  assertOutboundUrlResolvesAllowed,
} from '../config/outbound-url';
import { Prisma, PrismaClient } from '@prisma/client';
import { SpaceService } from '../space/space.service';
import { ConfigService } from '@nestjs/config';
import { spawn, ChildProcess } from 'child_process';
import * as path from 'path';
import * as fs from 'fs';

export interface CreateMCPServerDto {
  name: string;
  description?: string;
  category?: string;
  transport?: string;
  command?: string;
  args?: any;
  env?: any;
  /** Remote endpoint for sse/http transports. */
  url?: string;
  /** Custom headers for sse/http; values may use ${VAR} placeholders. */
  headers?: any;
  enabled?: boolean;
}

export interface UpdateMCPServerDto {
  name?: string;
  description?: string;
  category?: string;
  transport?: string;
  command?: string;
  args?: any;
  env?: any;
  url?: string;
  headers?: any;
  enabled?: boolean;
}

/**
 * Placeholder returned instead of stored header/env values
 * (settings-configuration spec §2). Submitting it back unchanged
 * keeps the stored value; any other value replaces it.
 */
export const MCP_SECRET_MASK = '••••••••';

const MCP_TRANSPORTS = ['stdio', 'sse', 'http'] as const;

@Injectable()
export class MCPServerService {
  private readonly logger = new Logger(MCPServerService.name);

  constructor(
    @Inject('PRISMA_CLIENT') private prisma: PrismaClient,
    private configService: ConfigService,
    private readonly spaceService: SpaceService,
    @Optional() private readonly oauth?: MCPOAuthService,
  ) {}

  // Custom servers are per-user self-service: a row with ownerId
  // belongs to that user alone (invisible and unwritable to other
  // ordinary users); ownerId null is deployment-global configuration
  // managed by administrators and read-only for everyone else.

  private async audit(
    userId: string | undefined, id: string, action: string,
  ) {
    if (!userId) return;
    try {
      await (this.prisma as any).extensionAudit?.create({
        data: { extensionKey: `mcp.${id}`, userId, action },
      });
    } catch { /* audit must not block the operation it records */ }
  }

  /** Rows the actor may see: own plus deployment-global. */
  private visibleWhere(actor?: { userId?: string; isAdmin?: boolean }) {
    if (actor?.isAdmin) return {};
    return { OR: [{ ownerId: actor?.userId ?? '__none__' }, { ownerId: null }] };
  }

  private async ownedOrGlobal(
    id: string,
    actor?: { userId?: string; isAdmin?: boolean },
  ) {
    const server = await this.prisma.mCPServer.findFirst({
      where: { id, spaceId: SpaceService.DEFAULT_WORK_SPACE_ID },
    });
    // Another user's server does not exist as far as the actor is
    // concerned: no existence leak through error shape.
    if (!server
      || (server.ownerId !== null
        && server.ownerId !== actor?.userId
        && !actor?.isAdmin)) {
      throw new NotFoundException(`MCP Server ${id} not found`);
    }
    return server;
  }

  private async assertWritable(
    id: string,
    actor?: { userId?: string; isAdmin?: boolean },
  ) {
    const server = await this.ownedOrGlobal(id, actor);
    if (server.ownerId === null && !actor?.isAdmin) {
      throw new NotFoundException(`MCP Server ${id} not found`);
    }
    return server;
  }

  async getServers(
    params?: { category?: string; enabled?: boolean },
    options: {
      redact?: boolean;
      actor?: { userId?: string; isAdmin?: boolean };
    } = {},
  ) {
    const where: any = {
      spaceId: SpaceService.DEFAULT_WORK_SPACE_ID,
      ...this.visibleWhere(options.actor),
    };
    if (params?.category) {
      where.category = params.category;
    }
    if (params?.enabled !== undefined) {
      where.enabled = params.enabled;
    }

    const servers = await this.prisma.mCPServer.findMany({
      where,
      orderBy: [{ enabled: 'desc' }, { createdAt: 'desc' }],
    });
    return servers.map((server) => this.maskSecrets(
      server,
      options.redact
        ?? (server.ownerId === null && !options.actor?.isAdmin),
    ));
  }

  async getServerById(
    id: string,
    options: {
      redact?: boolean;
      actor?: { userId?: string; isAdmin?: boolean };
    } = {},
  ) {
    const server = await this.ownedOrGlobal(id, options.actor);
    return this.maskSecrets(
      server,
      options.redact
        ?? (server.ownerId === null && !options.actor?.isAdmin),
    );
  }

  /** Header/env values never leave the gateway in list responses. */
  private maskSecrets<
    T extends {
      headers?: unknown;
      env?: unknown;
      command?: unknown;
      args?: unknown;
      url?: unknown;
    },
  >(server: T, redact = false): T {
    const mask = (value: unknown) =>
      value && typeof value === 'object' && !Array.isArray(value)
        ? Object.fromEntries(
            Object.keys(value as Record<string, unknown>).map((key) => [
              key,
              MCP_SECRET_MASK,
            ]),
          )
        : value;
    const masked = {
      ...server,
      headers: mask(server.headers),
      env: mask(server.env),
    };
    if (!redact) return masked;
    // Non-administrators see that a connector exists and its state,
    // not where it points or how it launches.
    return {
      ...masked,
      command: null,
      args: null,
      url: null,
      headers: null,
      env: null,
    } as T;
  }

  private assertPlaceholdersAllowed(values: Iterable<string>) {
    const bad = disallowedConnectorEnvName(values);
    if (bad) {
      throw new BadRequestException(
        `Placeholder \${${bad}} is not allowed: connector placeholders may only reference ${CONNECTOR_ENV_PREFIX}* environment variables.`,
      );
    }
  }

  private validateStringMap(
    value: unknown,
    field: string,
  ): Record<string, string> | undefined {
    if (value === undefined || value === null) return undefined;
    if (typeof value !== 'object' || Array.isArray(value)) {
      throw new BadRequestException(`${field} must be a JSON object.`);
    }
    const entries = Object.entries(value as Record<string, unknown>);
    if (entries.length > 64) {
      throw new BadRequestException(`${field} has too many entries.`);
    }
    const validated: Array<[string, string]> = [];
    for (const [key, entry] of entries) {
      if (
        !key ||
        key === '__proto__' ||
        key === 'constructor' ||
        key === 'prototype' ||
        key.length > 256 ||
        /[\r\n\0:]/.test(key) ||
        typeof entry !== 'string' ||
        entry.length > 8192 ||
        /[\r\n\0]/.test(entry)
      ) {
        throw new BadRequestException(`${field} contains an invalid entry.`);
      }
      validated.push([key, entry]);
    }
    // fromEntries defines own properties, so a key like
    // "__proto__" (rejected above anyway) cannot pollute.
    return Object.fromEntries(validated);
  }

  /**
   * Normalise a create/update payload to the fields its transport
   * actually uses (settings-configuration spec §2): remote servers
   * require a credential-free http(s) URL, stdio requires a
   * command, and fields of the other transport are cleared so a
   * stale command or URL never lingers behind a transport switch.
   * Masked header/env values resolve back to the stored secret.
   */
  private normalise(
    data: CreateMCPServerDto | UpdateMCPServerDto,
    existing?: {
      transport: string;
      command: string | null;
      args: unknown;
      env: unknown;
      url: string | null;
      headers: unknown;
    } | null,
  ) {
    const transport = data.transport ?? existing?.transport ?? 'stdio';
    if (!(MCP_TRANSPORTS as readonly string[]).includes(transport)) {
      throw new BadRequestException(
        `Transport must be one of ${MCP_TRANSPORTS.join(', ')}.`,
      );
    }
    const unmask = (
      incoming: Record<string, string> | undefined,
      stored: unknown,
    ): Record<string, string> | undefined => {
      if (incoming === undefined) return undefined;
      const previous =
        stored && typeof stored === 'object' && !Array.isArray(stored)
          ? (stored as Record<string, unknown>)
          : {};
      return Object.fromEntries(
        Object.entries(incoming).map(([key, value]) => {
          if (value === MCP_SECRET_MASK) {
            if (typeof previous[key] !== 'string') {
              throw new BadRequestException(
                `Masked value for "${key}" has no stored value to keep; enter the real value.`,
              );
            }
            return [key, previous[key] as string];
          }
          return [key, value];
        }),
      );
    };

    if (transport === 'stdio') {
      const command = (data.command ?? existing?.command ?? '').trim();
      if (!command) {
        throw new BadRequestException(
          'A stdio connector requires a command.',
        );
      }
      const args = data.args ?? existing?.args ?? [];
      if (
        !Array.isArray(args) ||
        args.length > 64 ||
        args.some((arg) => typeof arg !== 'string' || arg.length > 4096)
      ) {
        throw new BadRequestException('Args must be a JSON array of strings.');
      }
      const env = unmask(
        this.validateStringMap(data.env, 'Env'),
        existing?.env,
      );
      this.assertPlaceholdersAllowed([
        command,
        ...args,
        ...Object.values(env ?? {}),
      ]);
      return {
        transport,
        command,
        args,
        env:
          env ?? (existing?.env as Record<string, string> | null) ?? {},
        url: null,
        headers: Prisma.DbNull,
      };
    }

    const rawUrl = (data.url ?? existing?.url ?? '').trim();
    if (!rawUrl) {
      throw new BadRequestException(
        `A ${transport} connector requires a URL.`,
      );
    }
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      throw new BadRequestException('Connector URL is not a valid URL.');
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new BadRequestException('Connector URL must use http or https.');
    }
    if (parsed.username || parsed.password) {
      throw new BadRequestException(
        'Connector URL must not embed credentials; use headers instead.',
      );
    }
    try {
      assertOutboundUrlAllowed(rawUrl);
    } catch (error) {
      throw new BadRequestException(
        error instanceof Error ? error.message : 'Connector URL is not allowed.',
      );
    }
    const headers = unmask(
      this.validateStringMap(data.headers, 'Headers'),
      existing?.headers,
    );
    this.assertPlaceholdersAllowed([
      rawUrl,
      ...Object.values(headers ?? {}),
    ]);
    return {
      transport,
      command: null,
      args: Prisma.DbNull,
      env: Prisma.DbNull,
      url: rawUrl,
      headers:
        headers ??
        (existing?.headers as Record<string, string> | null) ??
        {},
    };
  }

  async createServer(data: CreateMCPServerDto, ownerId?: string) {
    const name = typeof data.name === 'string' ? data.name.trim() : '';
    if (!name || name.length > 200) {
      throw new BadRequestException('A connector name is required.');
    }
    if (data.enabled !== undefined && typeof data.enabled !== 'boolean') {
      throw new BadRequestException('enabled must be a boolean.');
    }
    await this.assertNameAvailable(name, undefined, ownerId ?? null);
    const server = await this.prisma.mCPServer.create({
      data: {
        name,
        description: data.description ?? null,
        category: data.category ?? null,
        ...this.normalise(data),
        enabled: data.enabled ?? true,
        status: 'unknown',
        spaceId: SpaceService.DEFAULT_WORK_SPACE_ID,
        ownerId: ownerId ?? null,
      },
    });
    await this.audit(ownerId, server.id, 'custom-server-create');
    return this.maskSecrets(server);
  }

  async updateServer(
    id: string,
    data: UpdateMCPServerDto,
    actor?: { userId?: string; isAdmin?: boolean },
  ) {
    const existing = actor
      ? await this.assertWritable(id, actor)
      : await this.ownedOrGlobal(id, { isAdmin: true });
    if (data.enabled !== undefined && typeof data.enabled !== 'boolean') {
      throw new BadRequestException('enabled must be a boolean.');
    }
    if (data.name !== undefined) {
      const name = typeof data.name === 'string' ? data.name.trim() : '';
      if (!name || name.length > 200) {
        throw new BadRequestException('A connector name is required.');
      }
      if (name !== existing.name) {
        await this.assertNameAvailable(name, id, existing.ownerId);
      }
    }
    // A toggle-only update (enabled) must not re-validate or clear
    // the transport fields it does not mention.
    const touchesTransport =
      data.transport !== undefined ||
      data.command !== undefined ||
      data.args !== undefined ||
      data.env !== undefined ||
      data.url !== undefined ||
      data.headers !== undefined;
    const server = await this.prisma.mCPServer.update({
      where: { id },
      data: {
        ...(data.name !== undefined ? { name: data.name.trim() } : {}),
        ...(data.description !== undefined
          ? { description: data.description }
          : {}),
        ...(data.category !== undefined ? { category: data.category } : {}),
        ...(data.enabled !== undefined ? { enabled: data.enabled } : {}),
        ...(touchesTransport ? this.normalise(data, existing) : {}),
      },
    });
    await this.audit(actor?.userId, id, 'custom-server-update');
    return this.maskSecrets(server);
  }

  private async assertNameAvailable(
    name: string,
    exceptId?: string,
    ownerId: string | null = null,
  ) {
    const clash = await this.prisma.mCPServer.findFirst({
      where: {
        name,
        spaceId: SpaceService.DEFAULT_WORK_SPACE_ID,
        ownerId,
      },
    });
    if (clash && clash.id !== exceptId) {
      throw new ConflictException(
        `A connector named "${name}" already exists.`,
      );
    }
  }

  async deleteServer(
    id: string,
    actor?: { userId?: string; isAdmin?: boolean },
  ) {
    const existing = actor
      ? await this.assertWritable(id, actor)
      : await this.ownedOrGlobal(id, { isAdmin: true });
    const result = await this.prisma.mCPServer.deleteMany({
      where: {
        id,
        spaceId: SpaceService.DEFAULT_WORK_SPACE_ID,
        ownerId: existing.ownerId,
      },
    });
    if (result.count === 0)
      throw new NotFoundException(`MCP Server ${id} not found`);
    await this.audit(actor?.userId, id, 'custom-server-delete');
    return { success: true };
  }

  /**
   * Real health probe. `userId` is the administrator triggering the
   * check; when the connector has an OAuth client registered, the
   * probe carries that user's OAuth token so an authenticated
   * endpoint can actually answer initialize. Without a user (the
   * scheduler) no token is attached and 401/403 reads as degraded.
   */
  async checkHealth(
    id: string,
    userId?: string,
    actor?: { userId?: string; isAdmin?: boolean },
  ): Promise<{ status: string; latency?: number; error?: string }> {
    const server = actor
      ? await this.assertWritable(id, actor)
      : await this.ownedOrGlobal(id, { isAdmin: true });

    if (!server.enabled) {
      await this.updateServerStatus(server.id, 'offline');
      return { status: 'offline', error: 'Connector is disabled.' };
    }

    if (server.transport === 'stdio' && server.command) {
      return this.checkStdioHealth(server);
    }
    if (
      (server.transport === 'sse' || server.transport === 'http') &&
      server.url
    ) {
      return this.checkRemoteHealth(server, userId);
    }
    await this.updateServerStatus(server.id, 'offline');
    return { status: 'offline', error: 'Connector is not configured.' };
  }

  /**
   * Remote probe: http sends an MCP initialize JSON-RPC request and
   * requires a JSON-RPC result for it (a bare 2xx from any web
   * server is not online); sse requires an event-stream response
   * whose first events carry an endpoint/message. 401/403 is
   * degraded (up, needs auth), anything else offline.
   */
  private async checkRemoteHealth(
    server: any,
    userId?: string,
  ): Promise<{ status: string; latency?: number; error?: string }> {
    const start = Date.now();
    const headers = this.resolveEnvVars(
      (server.headers as Record<string, string> | null) ?? {},
    );
    let status = 'offline';
    let error: string | undefined;
    try {
      // Attach the triggering user's OAuth token when registered.
      // A token problem is reported, not silently probed without it
      // and not allowed to fail other connectors' checks.
      if (userId && this.oauth?.isRegistered(server.id)) {
        try {
          headers.authorization = `Bearer ${await this.oauth.accessToken(userId, server.id)}`;
        } catch (oauthError) {
          status = 'degraded';
          error =
            oauthError instanceof Error
              ? oauthError.message
              : 'OAuth token unavailable.';
          await this.updateServerStatus(server.id, status);
          return { status, latency: Date.now() - start, error };
        }
      }
      await assertOutboundUrlResolvesAllowed(server.url);
      const response =
        server.transport === 'http'
          ? await fetch(server.url, {
              method: 'POST',
              headers: {
                ...headers,
                'content-type': 'application/json',
                accept: 'application/json, text/event-stream',
              },
              body: JSON.stringify({
                jsonrpc: '2.0',
                id: 1,
                method: 'initialize',
                params: {
                  protocolVersion: '2025-03-26',
                  capabilities: {},
                  clientInfo: { name: 'ocean-health-check', version: '1.0.0' },
                },
              }),
              redirect: 'error',
              signal: AbortSignal.timeout(5000),
            })
          : await fetch(server.url, {
              method: 'GET',
              headers: { ...headers, accept: 'text/event-stream' },
              redirect: 'error',
              signal: AbortSignal.timeout(5000),
            });
      if (response.status === 401 || response.status === 403) {
        status = 'degraded';
        error = 'Endpoint requires authentication.';
        await response.body?.cancel().catch(() => undefined);
      } else if (response.status >= 200 && response.status < 300) {
        const verdict =
          server.transport === 'http'
            ? await this.verifyInitializeResponse(response)
            : await this.verifySseResponse(response);
        status = verdict.ok ? 'online' : 'offline';
        error = verdict.error;
      } else {
        status = 'offline';
        error = `Endpoint returned HTTP ${response.status}.`;
        await response.body?.cancel().catch(() => undefined);
      }
    } catch {
      status = 'offline';
      error = 'Endpoint is unreachable.';
    }
    await this.updateServerStatus(server.id, status);
    return { status, latency: Date.now() - start, error };
  }

  /** Read a bounded body and require a JSON-RPC initialize result. */
  private async verifyInitializeResponse(
    response: Response,
  ): Promise<{ ok: boolean; error?: string }> {
    const text = await this.readBounded(response, 256 * 1024);
    if (text === null) {
      return { ok: false, error: 'Initialize response was too large.' };
    }
    // Streamable HTTP may answer as JSON or as an SSE stream of
    // JSON-RPC messages; accept either framing, require the result.
    const payloads = text
      .split(/\r?\n/)
      .map((line) => line.replace(/^data:\s?/, '').trim())
      .filter((line) => line.startsWith('{'));
    if (payloads.length === 0 && text.trim().startsWith('{')) {
      payloads.push(text.trim());
    }
    for (const payload of payloads) {
      try {
        const message = JSON.parse(payload);
        if (message?.jsonrpc !== '2.0' || message?.id !== 1) continue;
        if (message.result && typeof message.result === 'object') {
          return { ok: true };
        }
        if (message.error) {
          return {
            ok: false,
            error: 'Endpoint rejected the MCP initialize request.',
          };
        }
      } catch {
        // keep scanning frames
      }
    }
    return {
      ok: false,
      error: 'Endpoint did not return an MCP initialize result.',
    };
  }

  /** SSE handshake: event-stream content with an endpoint/message event. */
  private async verifySseResponse(
    response: Response,
  ): Promise<{ ok: boolean; error?: string }> {
    const contentType = response.headers.get('content-type') ?? '';
    if (!contentType.includes('text/event-stream')) {
      await response.body?.cancel().catch(() => undefined);
      return {
        ok: false,
        error: 'Endpoint did not return an event stream.',
      };
    }
    const text = await this.readBounded(response, 64 * 1024, 3000);
    if (text && /(^|\n)event:\s*(endpoint|message)\b/.test(text)) {
      return { ok: true };
    }
    return {
      ok: false,
      error: 'Event stream carried no MCP endpoint event.',
    };
  }

  private async readBounded(
    response: Response,
    limit: number,
    timeoutMs?: number,
  ): Promise<string | null> {
    if (!response.body) return '';
    const reader = (response.body as ReadableStream<Uint8Array>).getReader();
    const chunks: Buffer[] = [];
    let size = 0;
    const deadline = timeoutMs ? Date.now() + timeoutMs : Infinity;
    try {
      for (;;) {
        const remaining = deadline - Date.now();
        if (remaining <= 0) break;
        const read = reader.read();
        const result = timeoutMs
          ? await Promise.race([
              read,
              new Promise<null>((resolve) =>
                setTimeout(() => resolve(null), remaining),
              ),
            ])
          : await read;
        if (result === null || result.done) break;
        size += result.value.byteLength;
        if (size > limit) return null;
        chunks.push(Buffer.from(result.value));
        // Enough to judge an SSE handshake once an event arrived.
        if (timeoutMs && Buffer.concat(chunks).includes('event:')) break;
      }
    } catch {
      // fall through with what arrived
    } finally {
      await reader.cancel().catch(() => undefined);
    }
    return Buffer.concat(chunks).toString('utf8');
  }

  /**
   * Stdio probe: spawn, send initialize, require its JSON-RPC
   * result. A process that merely starts (or exits) is not online.
   * The child gets a minimal environment, not the gateway's.
   */
  private async checkStdioHealth(
    server: any,
  ): Promise<{ status: string; latency?: number; error?: string }> {
    const start = Date.now();
    const env = connectorChildEnv(
      this.resolveEnvVars(server.env || {}),
    );
    const finish = async (status: string, error?: string) => {
      await this.updateServerStatus(server.id, status);
      return { status, latency: Date.now() - start, error };
    };
    let child: ChildProcess;
    try {
      child = spawn(
        this.resolveCommandPath(expandConnectorEnv(server.command), server.args),
        (Array.isArray(server.args) ? server.args : []).map((arg: string) =>
          expandConnectorEnv(arg),
        ),
        { env, stdio: ['pipe', 'pipe', 'pipe'] },
      );
    } catch {
      return finish('offline', 'Connector command could not start.');
    }
    return new Promise((resolve) => {
      let settled = false;
      let buffer = '';
      const settle = (status: string, error?: string) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        child.kill();
        void finish(status, error).then(resolve);
      };
      const timer = setTimeout(
        () => settle('offline', 'Connector did not answer initialize.'),
        3000,
      );
      child.on('error', () =>
        settle('offline', 'Connector command could not start.'),
      );
      child.on('exit', () =>
        settle('offline', 'Connector exited before answering initialize.'),
      );
      child.stdout?.on('data', (chunk: Buffer) => {
        buffer += chunk.toString('utf8');
        if (buffer.length > 256 * 1024) {
          settle('offline', 'Connector initialize response was too large.');
          return;
        }
        for (const line of buffer.split(/\r?\n/)) {
          if (!line.trim().startsWith('{')) continue;
          try {
            const message = JSON.parse(line);
            if (message?.jsonrpc === '2.0' && message?.id === 1) {
              if (message.result) settle('online');
              else
                settle(
                  'offline',
                  'Connector rejected the MCP initialize request.',
                );
              return;
            }
          } catch {
            // partial line; wait for more
          }
        }
      });
      child.stdin?.on('error', () => undefined);
      child.stdin?.write(
        `${JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: '2025-03-26',
            capabilities: {},
            clientInfo: { name: 'ocean-health-check', version: '1.0.0' },
          },
        })}\n`,
      );
    });
  }

  private resolveEnvVars(env: Record<string, string>): Record<string, string> {
    return expandConnectorEnvMap(env, (name) =>
      this.configService.get<string>(name) ?? process.env[name],
    );
  }

  private resolveCommandPath(command: string, args: string[] = []): string {
    // If command is 'node' and args point to a relative path, resolve it
    if (command === 'node' && args?.[0]) {
      const relativePath = args[0];
      // Try relative to gateway root
      const gatewayRoot = path.join(__dirname, '../..');
      const absolutePath = path.resolve(gatewayRoot, relativePath);
      if (fs.existsSync(absolutePath)) {
        return absolutePath;
      }
      // Try relative to workspace root
      const workspaceRoot = path.join(__dirname, '../../..');
      const wsPath = path.resolve(workspaceRoot, relativePath);
      if (fs.existsSync(wsPath)) {
        return wsPath;
      }
    }
    return command;
  }

  private async updateServerStatus(id: string, status: string) {
    await this.prisma.mCPServer.update({
      where: { id },
      data: { status, lastCheck: new Date() },
    });
  }

  /**
   * Check health of all servers in the managed space and update
   * their status. One connector's failure never fails the batch.
   */
  async checkAllServers(userId?: string) {
    const servers = await this.prisma.mCPServer.findMany({
      where: {
        spaceId: SpaceService.DEFAULT_WORK_SPACE_ID,
        ownerId: null,
      },
    });
    const unique = [...new Map(servers.map((srv) => [srv.id, srv])).values()];
    const results = await Promise.allSettled(
      unique.map((server) => this.checkHealth(server.id, userId)),
    );
    const statuses: Record<string, string> = {};
    unique.forEach((server, idx) => {
      const result = results[idx];
      statuses[server.id] =
        result.status === 'fulfilled' ? result.value.status : 'offline';
    });
    return statuses;
  }

  /**
   * Sync servers from mcp.config.json into the database.
   * Idempotent and de-duplicated: repeated names in the file sync
   * once (last entry wins), pre-existing duplicate rows for a name
   * collapse into the earliest row, and fields the file omits keep
   * their stored values instead of being cleared.
   */
  async syncFromConfig(explicitPath?: string) {
    const possiblePaths = [
      path.join(__dirname, '../../mcp.config.json'),
      path.join(__dirname, '../mcp.config.json'),
      path.join(process.cwd(), 'mcp.config.json'),
      path.join(process.cwd(), 'apps/gateway/mcp.config.json'),
    ];
    const configPath =
      explicitPath ??
      possiblePaths.find((candidate) => fs.existsSync(candidate));
    if (!configPath) {
      return {
        synced: 0,
        message: 'No mcp.config.json found in expected locations',
      };
    }

    let config: any;
    try {
      config = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
    } catch {
      throw new BadRequestException(
        'mcp.config.json is not valid JSON; nothing was synced.',
      );
    }
    const entries: any[] = Array.isArray(config?.mcpServers)
      ? config.mcpServers
      : [];
    const byName = new Map<string, any>();
    for (const entry of entries) {
      const name =
        typeof entry?.name === 'string' ? entry.name.trim() : '';
      if (!name) continue;
      byName.set(name, { ...entry, name });
    }

    let synced = 0;
    let deduplicated = 0;
    for (const srv of byName.values()) {
      const transport = srv.transport || 'stdio';
      if (!(MCP_TRANSPORTS as readonly string[]).includes(transport)) {
        throw new BadRequestException(
          `Connector "${srv.name}" has an unsupported transport; nothing was synced for it.`,
        );
      }
      const rows = await this.prisma.mCPServer.findMany({
        where: {
          name: srv.name,
          spaceId: SpaceService.DEFAULT_WORK_SPACE_ID,
          ownerId: null,
        },
        orderBy: { createdAt: 'asc' },
      });
      const [existing, ...duplicates] = rows;
      for (const duplicate of duplicates) {
        await this.prisma.mCPServer.deleteMany({
          where: {
            id: duplicate.id,
            spaceId: SpaceService.DEFAULT_WORK_SPACE_ID,
            ownerId: null,
          },
        });
        deduplicated++;
      }
      const data = {
        description: srv.description ?? existing?.description ?? null,
        category: srv.category ?? existing?.category ?? null,
        transport,
        command:
          transport === 'stdio'
            ? (srv.command ?? existing?.command ?? null)
            : null,
        args:
          transport === 'stdio'
            ? (srv.args ?? existing?.args ?? [])
            : Prisma.DbNull,
        env:
          transport === 'stdio'
            ? (srv.env ?? existing?.env ?? {})
            : Prisma.DbNull,
        url:
          transport === 'stdio' ? null : (srv.url ?? existing?.url ?? null),
        headers:
          transport === 'stdio'
            ? Prisma.DbNull
            : (srv.headers ?? existing?.headers ?? {}),
        enabled: srv.enabled ?? existing?.enabled ?? true,
      };
      // Synced definitions obey the same placeholder whitelist.
      this.assertPlaceholdersAllowed([
        ...(data.command ? [data.command] : []),
        ...(Array.isArray(data.args) ? data.args : []),
        ...(data.url ? [data.url] : []),
        ...Object.values(
          (data.env && typeof data.env === 'object'
            ? data.env
            : {}) as Record<string, string>,
        ).filter((value) => typeof value === 'string'),
        ...Object.values(
          (data.headers && typeof data.headers === 'object'
            ? data.headers
            : {}) as Record<string, string>,
        ).filter((value) => typeof value === 'string'),
      ]);
      if (existing) {
        await this.prisma.mCPServer.update({
          where: { id: existing.id },
          data,
        });
      } else {
        await this.prisma.mCPServer.create({
          data: {
            name: srv.name,
            ...data,
            status: 'unknown',
            spaceId: SpaceService.DEFAULT_WORK_SPACE_ID,
          },
        });
      }
      synced++;
    }

    return {
      synced,
      deduplicated,
      message: `Synced ${synced} MCP servers from config`,
    };
  }

}
