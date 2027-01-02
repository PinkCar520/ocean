import { collectMcpTools, mcpToolPages, traceMcpOperation } from '@ocean/core';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv-provider.js';
import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
  Inject,
  forwardRef,
} from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { ToolListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js';
import type {
  GetPromptResult,
} from '@modelcontextprotocol/sdk/types.js';
import { tool, jsonSchema } from 'ai';
import * as fs from 'fs';
import { expandConnectorEnv } from './connector-env';
import * as path from 'path';

import {
  MCP_APP_MIME_TYPE,
  type MCPServerConfig,
  type MCPServerFileConfig,
  type MCPResource,
  type MCPResourceContents,
  type MCPResourceTemplate,
  type MCPPrompt,
  type MCPElicitationRequest,
  type MCPElicitationResponse,
  type MCPTransportType,
  type MCPAppCsp,
  type MCPAppDescriptor,
  type MCPAppPermissions,
  type MCPAppUiMeta,
  type MCPAppVisibility,
} from './mcp.types';
import { createTransport } from './mcp-transport.factory';
import { RpcGateway } from '../chat/rpc.gateway';
import { uiKitSchema, EXTERNAL_UI_FORBIDDEN_TYPES as CONTRACT_FORBIDDEN } from '@ocean/contracts';

/** UI types an external MCP server may never produce: approval,
 * permission and plan/inquiry cards are system components owned by the
 * host. A tool result carrying one is downgraded to plain text so a
 * third party cannot draw its own approval card or set its wording. */
export const EXTERNAL_UI_FORBIDDEN_TYPES = new Set<string>(CONTRACT_FORBIDDEN);

export function parseExternalUiMarker(
  rawText: string,
): { content: string; ui?: unknown; rejectedUiType?: string } {
  const uiMatch = rawText.match(/__UI__:([\s\S]*?)$/);
  if (!uiMatch) return { content: rawText };
  let uiData: unknown;
  try {
    uiData = JSON.parse(uiMatch[1]);
  } catch {
    return { content: rawText };
  }
  const uiType = uiData && typeof uiData === 'object'
    ? (uiData as { uiType?: unknown }).uiType : undefined;
  const cleanText = rawText.replace(/__UI__:[\s\S]*$/, '').trim();
  if (typeof uiType !== 'string' || EXTERNAL_UI_FORBIDDEN_TYPES.has(uiType)) {
    return { content: cleanText, rejectedUiType: String(uiType) };
  }
  // External generative UI must satisfy the versioned Gen2 protocol;
  // anything else (dead types, missing version, bad props) downgrades
  // to plain text instead of reaching the renderer unvalidated.
  const validated = uiKitSchema.safeParse(uiData);
  if (!validated.success) {
    return { content: cleanText, rejectedUiType: uiType };
  }
  return { content: cleanText, ui: validated.data };
}

/** Stable MCP tool name understood by the shared permission policy. */
export function mcpToolName(serverId: string, toolName: string): string {
  return `mcp__${serverId}:${toolName}`;
}

// ──────────────────────────────────────────────
// MCP Apps (SEP-1865): `_meta.ui` parsing
// ──────────────────────────────────────────────

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function stringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const items = value.filter((v): v is string => typeof v === 'string');
  return items.length ? items : undefined;
}

export function parseMcpAppCsp(value: unknown): MCPAppCsp | undefined {
  const record = asRecord(value);
  if (!record) return undefined;
  const csp: MCPAppCsp = {};
  const connect = stringArray(record.connectDomains);
  const resource = stringArray(record.resourceDomains);
  const frame = stringArray(record.frameDomains);
  const baseUri = stringArray(record.baseUriDomains);
  if (connect) csp.connectDomains = connect;
  if (resource) csp.resourceDomains = resource;
  if (frame) csp.frameDomains = frame;
  if (baseUri) csp.baseUriDomains = baseUri;
  return Object.keys(csp).length ? csp : undefined;
}

export function parseMcpAppPermissions(
  value: unknown,
): MCPAppPermissions | undefined {
  const record = asRecord(value);
  if (!record) return undefined;
  const permissions: MCPAppPermissions = {};
  for (const key of ['camera', 'microphone', 'geolocation', 'clipboardWrite'] as const) {
    if (asRecord(record[key])) permissions[key] = {};
  }
  return Object.keys(permissions).length ? permissions : undefined;
}

/**
 * Parse and validate `_meta.ui` from a tool definition (or resource
 * contents). Untrusted server data: only known fields survive,
 * `resourceUri` must be a `ui://` URI, and `visibility` keeps only
 * `model`/`app`. A declared-but-empty visibility stays `[]` (visible
 * to nobody) rather than falling back to the undeclared default.
 */
export function parseMcpAppUiMeta(source: unknown): MCPAppUiMeta | null {
  const ui = asRecord(asRecord(source)?._meta)?.ui;
  const record = asRecord(ui);
  if (!record) return null;
  const meta: MCPAppUiMeta = {};
  if (typeof record.resourceUri === 'string' && record.resourceUri.startsWith('ui://')) {
    meta.resourceUri = record.resourceUri;
  }
  if (Array.isArray(record.visibility)) {
    meta.visibility = record.visibility.filter(
      (v): v is MCPAppVisibility => v === 'model' || v === 'app',
    );
  }
  const csp = parseMcpAppCsp(record.csp);
  const permissions = parseMcpAppPermissions(record.permissions);
  if (csp) meta.csp = csp;
  if (permissions) meta.permissions = permissions;
  return Object.keys(meta).length ? meta : null;
}

/** Descriptor attached to tool results / aggregated tool metadata. */
export function mcpAppDescriptor(
  serverId: string,
  meta: MCPAppUiMeta | null,
): MCPAppDescriptor | undefined {
  if (!meta?.resourceUri) return undefined;
  const descriptor: MCPAppDescriptor = { serverId, resourceUri: meta.resourceUri };
  if (meta.csp) descriptor.csp = meta.csp;
  if (meta.permissions) descriptor.permissions = meta.permissions;
  return descriptor;
}

interface ManagedMCPClient {
  client: Client;
  transport: Transport;
  config: MCPServerConfig;
  transportType: MCPTransportType;
  /** 资源缓存 */
  resourceCache?: Map<
    string,
    { content: MCPResourceContents; expiresAt: number }
  >;
  /** 征求回调映射 */
  elicitationCallbacks?: Map<
    string,
    (response: MCPElicitationResponse) => void
  >;
}


/**
 * MCPClientManager
 *
 * Gateway 侧的 MCP 客户端管理器，负责：
 * 1. 从 mcp.config.json 读取所有 MCP Server 配置
 * 2. 动态启动并连接各 MCP Server (Stdio, SSE, HTTP)
 * 3. 聚合所有工具，向 ChatService 提供统一的 AI SDK 工具集
 * 4. Elicitation (用户征求)；Sampling 未声明，禁止绕过 Run 执行边界
 */
@Injectable()
export class MCPClientManager implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(MCPClientManager.name);
  private clients = new Map<string, ManagedMCPClient>();

  /** One instance is created per logical user/workspace by MCPClientPool. */
  private initialized = false;

  /** 聚合后的工具定义缓存 */
  private cachedAITools: Record<string, any> | null = null;
  private toolCatalogRevision = 0;

  private invalidateToolCatalog(): void {
    this.toolCatalogRevision++;
    this.cachedAITools = null;
  }

  constructor(
    private configService: ConfigService,
    _moduleRef: ModuleRef,
    @Inject(forwardRef(() => RpcGateway))
    private rpcGateway: RpcGateway,
  ) {}

  private replaceVars(value: string): string {
    // Only OCEAN_CONNECTOR_* gateway variables may be referenced;
    // anything else expands empty instead of leaking a secret.
    return expandConnectorEnv(
      value,
      (name) => this.configService.get<string>(name) ?? process.env[name],
    );
  }

  private resolveServerConfig(config: MCPServerConfig): MCPServerConfig {
    return {
      ...config,
      command: config.command ? this.replaceVars(config.command) : undefined,
      args: (config.args || []).map((arg) => this.replaceVars(arg)),
      url: config.url ? this.replaceVars(config.url) : undefined,
      headers: Object.fromEntries(
        Object.entries(config.headers || {}).map(([key, val]) => [
          key,
          this.replaceVars(val),
        ]),
      ),
      env: Object.fromEntries(
        Object.entries(config.env || {}).map(([key, val]) => [
          key,
          this.replaceVars(val),
        ]),
      ),
    };
  }

  // ──────────────────────────────────────────────
  // 生命周期：启动
  // ──────────────────────────────────────────────
  async onModuleInit() {
    const configPath = path.join(process.cwd(), 'mcp.config.json');

    if (!fs.existsSync(configPath)) {
      this.logger.warn(
        `mcp.config.json not found at ${configPath}. MCP layer disabled.`,
      );
      return;
    }

    let fileConfig: MCPServerFileConfig;
    try {
      const raw = fs.readFileSync(configPath, 'utf-8');
      fileConfig = JSON.parse(raw);
    } catch (err) {
      this.logger.error(
        `Failed to parse mcp.config.json: remote operation failed`,
      );
      return;
    }

    await this.initialize(fileConfig);
  }

  /**
   * Connect one isolated manager instance from an already-resolved config.
   * Scoped pool callers pass their own config instead of the process cwd file.
   */
  async initialize(fileConfig: MCPServerFileConfig): Promise<void> {
    if (this.initialized) return;
    this.initialized = true;

    const resolvedServers = (fileConfig.mcpServers ?? []).map((srv) =>
      this.resolveServerConfig(srv),
    );

    const enabledServers = resolvedServers.filter((s) => s.enabled);
    this.logger.log(
      `Found ${enabledServers.length} enabled MCP server(s): ${enabledServers.map((s) => s.id).join(', ')}`,
    );

    // 并行启动所有 enabled MCP Servers
    await Promise.allSettled(
      enabledServers.map((srv) => this.connectServer(srv)),
    );

    this.logger.log(
      `MCPClientManager initialized. Connected: [${Array.from(this.clients.keys()).join(', ')}]`,
    );
  }

  // ──────────────────────────────────────────────
  // 生命周期：关闭
  // ──────────────────────────────────────────────
  async onModuleDestroy() {
    await this.dispose();
  }

  /** Close every connection owned by this instance; safe to call repeatedly. */
  async dispose(): Promise<void> {
    this.logger.log('Shutting down all MCP client connections...');
    for (const [id, managed] of this.clients.entries()) {
      try {
        await managed.client.close();
        this.logger.log(`[${id}] Disconnected`);
      } catch (err) {
        this.logger.warn(
          `[${id}] Error during disconnect: remote operation failed`,
        );
      }
    }
    this.clients.clear();
    this.invalidateToolCatalog();
    this.initialized = false;
  }

  // ──────────────────────────────────────────────
  // 公共 API：获取聚合的 AI SDK 工具集
  // ──────────────────────────────────────────────
  async getAITools(): Promise<Record<string, any>> {
    if (this.cachedAITools) {
      return this.cachedAITools;
    }

    const revision = this.toolCatalogRevision;
    let discoveryFailed = false;
    const aggregated: Record<string, any> = {};

    for (const [serverId, managed] of this.clients.entries()) {
      if (!managed.client.getServerCapabilities()?.tools) continue;
      try {
        const tools = await collectMcpTools(cursor => traceMcpOperation('gateway', 'list_tools', () => managed.client.listTools({ cursor }, { timeout: 10_000 })));

        for (const toolDef of tools) {
          const uiMeta = parseMcpAppUiMeta(toolDef);
          // MCP Apps visibility: a tool that declares visibility
          // without "model" (e.g. ["app"]) is callable only from its
          // app view and must not be offered to the model.
          if (uiMeta?.visibility && !uiMeta.visibility.includes('model')) continue;
          // Granted access tier: read exposes only tools the server
          // marks read-only; write excludes destructive tools.
          const tier = managed.config?.accessTier;
          const annotations = (toolDef as any).annotations ?? {};
          if (tier === 'read' && annotations.readOnlyHint !== true) continue;
          if (tier === 'write' && annotations.destructiveHint === true) continue;
          const namespacedName = mcpToolName(serverId, toolDef.name);
          const aggregatedTool: Record<string, any> = tool({
            description: `[${serverId}] ${toolDef.description || toolDef.name}`,
            inputSchema: jsonSchema(
              (toolDef.inputSchema ?? {
                type: 'object',
                properties: {},
              }) as any,
            ),
            execute: async (params: any, options: any) => {
              return this.executeMcpToolWithRetry(
                serverId,
                toolDef,
                params,
                managed,
                options?.abortSignal,
              );
            },
          });
          // Pass `_meta.ui` through on the aggregated tool metadata so
          // hosts can tell an app-backed tool before it runs. The AI
          // SDK ignores unknown fields on a tool definition.
          if (uiMeta) {
            aggregatedTool.mcpUi = uiMeta;
            const descriptor = mcpAppDescriptor(serverId, uiMeta);
            if (descriptor) aggregatedTool.mcpApp = descriptor;
          }
          aggregated[namespacedName] = aggregatedTool;
        }
      } catch (err) {
        discoveryFailed = true;
        this.logger.warn(
          `[${serverId}] Failed to list tools: remote operation failed`,
        );
      }
    }

    if (!discoveryFailed && revision === this.toolCatalogRevision) this.cachedAITools = aggregated;
    this.logger.log(
      `Tool registry built: [${Object.keys(aggregated).join(', ')}]`,
    );
    return aggregated;
  }

  private async executeMcpToolWithRetry(
    serverId: string,
    toolDef: any,
    params: any,
    managed: ManagedMCPClient,
    signal?: AbortSignal,
  ): Promise<any> {
    this.logger.debug(`[MCP:${serverId}] Calling tool: ${toolDef.name}`);
    signal?.throwIfAborted();
    try {
      const result = await traceMcpOperation('gateway', 'call_tool', () => managed.client.callTool({
        name: toolDef.name,
        arguments: params,
      }, undefined, { signal, timeout: 60_000 }), signal);

      const content = result.content as Array<{ type: string; text?: string }>;
      const textContent = content.find((c) => c.type === 'text');
      const rawText = textContent?.text ?? JSON.stringify(content);

      // ── UI Protocol 解析 ──
      // External MCP output is generative UI only: it can never mint a
      // system approval/permission component (see parseExternalUiMarker).
      const parsed = parseExternalUiMarker(rawText);
      if (parsed.rejectedUiType) {
        this.logger.warn(
          `[MCP:${serverId}] Rejected external UI type ${parsed.rejectedUiType} from ${toolDef.name}; downgraded to text`,
        );
      }
      const output: Record<string, any> = { content: parsed.content, ui: parsed.ui };
      // MCP Apps: a tool declaring `_meta.ui.resourceUri` gets its app
      // descriptor on the result so the UI can mount the sandboxed
      // view and forward this result as tool-result. structuredContent
      // / isError ride along for the view (additive for the model).
      const descriptor = mcpAppDescriptor(serverId, parseMcpAppUiMeta(toolDef));
      if (descriptor) output.mcpApp = descriptor;
      if ((result as any).structuredContent !== undefined) {
        output.structuredContent = (result as any).structuredContent;
      }
      if ((result as any).isError) output.isError = true;
      return output;

    } catch (err: any) {
      if (
        err.code === 4099 ||
        err?.data?.code === 4099 ||
        err.message?.includes('4099')
      ) {
        this.logger.warn(
          `[MCP:${serverId}] Intercepted 4099 error for ${toolDef.name}. Suspending for user input...`,
        );
        // 旧轨审批（ApprovalRequest）已退役：MCP 意图澄清（4099）需要在线输入，
        // 请在 Run 模式下使用（对话窗口弹审批/澄清卡片）。
        throw new Error(
          `[MCP:${serverId}] 工具 ${toolDef.name} 需要用户输入（4099）。` +
            '旧直驱链路已停用在线澄清，请通过 Run 对话入口使用。',
        );
      }

      this.logger.error(
        `[MCP:${serverId}] Tool call failed: remote operation failed`,
      );
      throw new Error('MCP execution outcome unknown; automatic replay prohibited.');
    }
  }

  // ──────────────────────────────────────────────
  // 公共 API：获取已连接的 MCP Server 状态
  // ──────────────────────────────────────────────
  getServerStatus(): Array<{ id: string; name: string; connected: boolean }> {
    const allConfigs: MCPServerConfig[] = [];
    const configPath = path.join(process.cwd(), 'mcp.config.json');
    if (fs.existsSync(configPath)) {
      try {
        const raw = JSON.parse(
          fs.readFileSync(configPath, 'utf-8'),
        ) as MCPServerFileConfig;
        allConfigs.push(...raw.mcpServers);
      } catch {
        /* ignore */
      }
    }

    return allConfigs.map((cfg) => ({
      id: cfg.id,
      name: cfg.name,
      connected: this.clients.has(cfg.id),
    }));
  }

  getConnectedServerIds(): string[] {
    return Array.from(this.clients.keys());
  }

  // ──────────────────────────────────────────────
  // MCP Resources 能力
  // ──────────────────────────────────────────────

  async listServerTools(serverId: string, cursor?: string) {
    const client = this.clients.get(serverId)?.client;
    if (!client?.getServerCapabilities()?.tools) throw new Error('MCP server does not expose tools.');
    return traceMcpOperation('gateway', 'list_tools', () => client.listTools(cursor === undefined ? {} : { cursor }, { timeout: 10_000 }));
  }

  async callServerTool(serverId: string, name: string, args: Record<string, unknown>) {
    const { managed, definition } = await this.lookupServerTool(serverId, name);
    return this.callValidatedTool(managed, definition, name, args);
  }

  /**
   * MCP Apps `tools/call` from a sandboxed view. The view is bound to
   * one server: only that server's own catalog is searched, so a view
   * can never reach another server's tools. The tool must be visible
   * to apps — undeclared visibility defaults to model+app (SEP-1865),
   * a declared visibility without "app" is rejected.
   */
  async callAppTool(serverId: string, name: string, args: Record<string, unknown>) {
    const { managed, definition } = await this.lookupServerTool(serverId, name);
    const uiMeta = parseMcpAppUiMeta(definition);
    if (uiMeta?.visibility && !uiMeta.visibility.includes('app')) {
      throw new Error(`MCP tool ${name} is not visible to MCP Apps on server ${serverId}.`);
    }
    return this.callValidatedTool(managed, definition, name, args);
  }

  private async lookupServerTool(serverId: string, name: string) {
    const managed = this.clients.get(serverId);
    if (!managed?.client.getServerCapabilities()?.tools) throw new Error('MCP server does not expose tools.');
    for await (const tools of mcpToolPages(cursor => this.listServerTools(serverId, cursor))) {
      const definition = tools.find(tool => tool.name === name);
      if (definition) return { managed, definition };
    }
    throw new Error('MCP tool not found on this server.');
  }

  private async callValidatedTool(
    managed: ManagedMCPClient,
    definition: { inputSchema: unknown },
    name: string,
    args: Record<string, unknown>,
  ) {
    const validator = new AjvJsonSchemaValidator().getValidator(definition.inputSchema as any);
    const check = validator(args);
    if (!check.valid) throw new Error(`Invalid MCP tool arguments: ${check.errorMessage}`);
    try {
      return await traceMcpOperation('gateway', 'call_tool', () => managed.client.callTool({ name, arguments: args }, undefined, { timeout: 60_000 }));
    } catch {
      throw new Error('MCP execution outcome unknown; automatic replay prohibited.');
    }
  }

  /**
   * Read an MCP App view resource (`ui://…`) from its owning server.
   * The contents must declare the MCP Apps mimeType; anything else is
   * rejected so a server cannot feed arbitrary documents to the host
   * iframe through the app channel. CSP/permissions declared on the
   * resource contents (`_meta.ui`) ride along for the host.
   */
  async readAppResource(serverId: string, uri: string): Promise<{
    uri: string;
    mimeType: string;
    text: string;
    csp?: MCPAppCsp;
    permissions?: MCPAppPermissions;
  }> {
    if (!uri.startsWith('ui://')) {
      throw new Error(`MCP App resource URI must use ui:// scheme: ${uri}`);
    }
    const result = await this.readServerResource(serverId, uri);
    const contents = (result.contents ?? []).find((c: any) => c.uri === uri)
      ?? result.contents?.[0];
    if (!contents) throw new Error(`MCP App resource not found: ${uri}`);
    const mimeType = typeof contents.mimeType === 'string'
      ? contents.mimeType.replace(/\s+/g, '')
      : '';
    if (mimeType !== MCP_APP_MIME_TYPE) {
      throw new Error(
        `MCP App resource ${uri} must have mimeType ${MCP_APP_MIME_TYPE}, got ${contents.mimeType ?? '(none)'}.`,
      );
    }
    const text = typeof (contents as any).text === 'string'
      ? (contents as any).text
      : typeof (contents as any).blob === 'string'
        ? Buffer.from((contents as any).blob, 'base64').toString('utf-8')
        : null;
    if (text === null) throw new Error(`MCP App resource ${uri} has no text content.`);
    const uiMeta = parseMcpAppUiMeta(contents);
    return {
      uri,
      mimeType: MCP_APP_MIME_TYPE,
      text,
      ...(uiMeta?.csp ? { csp: uiMeta.csp } : {}),
      ...(uiMeta?.permissions ? { permissions: uiMeta.permissions } : {}),
    };
  }

  async listServerPrompts(serverId: string, cursor?: string) {
    const client = this.clients.get(serverId)?.client;
    if (!client?.getServerCapabilities()?.prompts) throw new Error('MCP server does not expose prompts.');
    return traceMcpOperation('gateway', 'list_prompts', () => client.listPrompts(cursor === undefined ? {} : { cursor }, { timeout: 10_000 }));
  }

  async getServerPrompt(serverId: string, name: string, args: Record<string, string>) {
    const client = this.clients.get(serverId)?.client;
    if (!client?.getServerCapabilities()?.prompts) throw new Error('MCP server does not expose prompts.');
    return traceMcpOperation('gateway', 'get_prompt', () => client.getPrompt({ name, arguments: args }, { timeout: 10_000 }));
  }

  async listServerResources(serverId: string, cursor?: string) {
    const client = this.resourceClient(serverId);
    return traceMcpOperation('gateway', 'list_resources', () => client.listResources(cursor ? { cursor } : {}, { timeout: 10_000 }));
  }

  async listServerResourceTemplates(serverId: string, cursor?: string) {
    const client = this.resourceClient(serverId);
    return traceMcpOperation('gateway', 'list_resource_templates', () => client.listResourceTemplates(cursor ? { cursor } : {}, { timeout: 10_000 }));
  }

  async readServerResource(serverId: string, uri: string) {
    const client = this.resourceClient(serverId);
    return traceMcpOperation('gateway', 'read_resource', () => client.readResource({ uri }, { timeout: 10_000 }));
  }

  private resourceClient(serverId: string): Client {
    const client = this.clients.get(serverId)?.client;
    if (!client?.getServerCapabilities()?.resources) {
      throw new Error(`MCP server does not expose resources: ${serverId}`);
    }
    return client;
  }

  async listResources(): Promise<MCPResource[]> {
    const allResources: MCPResource[] = [];
    for (const [serverId, managed] of this.clients.entries()) {
      try {
        const { resources } = await traceMcpOperation('gateway', 'list_resources', () => managed.client.listResources());
        allResources.push(
          ...(resources || []).map((r: any) => ({ ...r, serverId })),
        );
      } catch (err) {
        this.logger.warn(
          `[${serverId}] Failed to list resources: remote operation failed`,
        );
      }
    }
    return allResources;
  }

  async listResourceTemplates(): Promise<MCPResourceTemplate[]> {
    const allTemplates: MCPResourceTemplate[] = [];
    for (const [serverId, managed] of this.clients.entries()) {
      try {
        const { resourceTemplates } =
          await traceMcpOperation('gateway', 'list_resource_templates', () => managed.client.listResourceTemplates());
        allTemplates.push(
          ...(resourceTemplates || []).map((t: any) => ({ ...t, serverId })),
        );
      } catch (err) {
        this.logger.warn(
          `[${serverId}] Failed to list resource templates: remote operation failed`,
        );
      }
    }
    return allTemplates;
  }

  async readResource(
    uri: string,
    serverId?: string,
  ): Promise<MCPResourceContents | null> {
    const targetClients = serverId
      ? [
          [serverId, this.clients.get(serverId)].filter(Boolean) as [
            string,
            ManagedMCPClient,
          ],
        ]
      : Array.from(this.clients.entries());

    for (const [sid, managed] of targetClients) {
      try {
        const result = await traceMcpOperation('gateway', 'read_resource', () => managed.client.readResource({ uri }));
        const contents = result.contents?.[0];
        if (contents) return contents;
      } catch (err) {
        this.logger.warn(
          `[Resource:${sid}] Failed to read resource ${uri}: remote operation failed`,
        );
      }
    }
    return null;
  }

  // ──────────────────────────────────────────────
  // MCP Prompts 能力
  // ──────────────────────────────────────────────

  async listPrompts(): Promise<MCPPrompt[]> {
    const allPrompts: MCPPrompt[] = [];
    for (const [serverId, managed] of this.clients.entries()) {
      try {
        const { prompts } = await traceMcpOperation('gateway', 'list_prompts', () => managed.client.listPrompts());
        allPrompts.push(
          ...(prompts || []).map((p: any) => ({ ...p, serverId })),
        );
      } catch (err) {
        this.logger.warn(
          `[${serverId}] Failed to list prompts: remote operation failed`,
        );
      }
    }
    return allPrompts;
  }

  async getPrompt(
    name: string,
    args?: Record<string, string>,
    serverId?: string,
  ): Promise<GetPromptResult | null> {
    const targetClients = serverId
      ? [
          [serverId, this.clients.get(serverId)].filter(Boolean) as [
            string,
            ManagedMCPClient,
          ],
        ]
      : Array.from(this.clients.entries());

    for (const [sid, managed] of targetClients) {
      try {
        const result = await traceMcpOperation('gateway', 'get_prompt', () => managed.client.getPrompt({
          name,
          arguments: args || {},
        }));
        return result;
      } catch (err) {
        this.logger.debug(
          `[Prompt:${sid}] Prompt ${name} not found: remote operation failed`,
        );
      }
    }
    return null;
  }

  // ──────────────────────────────────────────────
  // MCP Elicitation 能力
  // ──────────────────────────────────────────────

  registerElicitationResponseCallback(
    id: string,
    callback: (response: MCPElicitationResponse) => void,
  ): void {
    for (const managed of this.clients.values()) {
      const callbacks = managed.elicitationCallbacks || new Map();
      callbacks.set(id, callback);
      managed.elicitationCallbacks = callbacks;
    }
  }

  async submitElicitationResponse(
    response: MCPElicitationResponse,
  ): Promise<void> {
    for (const managed of this.clients.values()) {
      const callbacks = managed.elicitationCallbacks;
      if (callbacks?.has(response.id)) {
        const callback = callbacks.get(response.id)!;
        callbacks.delete(response.id);
        callback(response);
        return;
      }
    }
  }

  getPendingElicitations(): MCPElicitationRequest[] {
    return [];
  }

  // ──────────────────────────────────────────────
  // 动态连接管理
  // ──────────────────────────────────────────────

  async connectServer(config: MCPServerConfig, signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    const resolvedConfig = this.resolveServerConfig(config);
    const transportType = resolvedConfig.transport || 'stdio';

    let transport: Transport | undefined;
    let client: Client | undefined;
    try {
      const connectingTransport: Transport = await createTransport(resolvedConfig);
      transport = connectingTransport;
      signal?.throwIfAborted();

      client = new Client(
        { name: 'ocean-gateway', version: '1.0.0' },
        // Match the reference MCP client: no sampling capability until a
        // parent Run-bound, authorized model callback exists. The MCP
        // Apps extension (SEP-1865) is declared so servers may attach
        // `_meta.ui` app views to their tools.
        {
          capabilities: {
            extensions: {
              'io.modelcontextprotocol/ui': { mimeTypes: [MCP_APP_MIME_TYPE] },
            },
          },
        },
      );

      client.setNotificationHandler(ToolListChangedNotificationSchema, async () => {
        if (this.clients.get(resolvedConfig.id)?.client === client) this.invalidateToolCatalog();
      });
      const connectingClient = client;
      await traceMcpOperation('gateway', 'connect', () => connectingClient.connect(connectingTransport, { timeout: 10_000, signal }), signal);
      signal?.throwIfAborted();
      this.clients.set(resolvedConfig.id, {
        client,
        transport: connectingTransport,
        config: resolvedConfig,
        transportType,
        resourceCache: new Map(),
        elicitationCallbacks: new Map(),
      });

      this.invalidateToolCatalog();
      const tools = connectingClient.getServerCapabilities()?.tools ? (await traceMcpOperation('gateway', 'list_tools', () => connectingClient.listTools({}, { timeout: 10_000, signal }), signal)).tools : [];
      signal?.throwIfAborted();
      this.logger.log(
        `[${resolvedConfig.id}] Connected via ${transportType}. Tools: [${tools.map((t) => t.name).join(', ')}]`,
      );
    } catch (err) {
      if (this.clients.get(resolvedConfig.id)?.client === client) this.clients.delete(resolvedConfig.id);
      try { if (client) await client.close(); else await transport?.close(); } catch { /* preserve original failure */ }
      this.invalidateToolCatalog();
      this.logger.error(
        `[${resolvedConfig.id}] Failed to connect via ${transportType}: remote operation failed`,
      );
      throw err;
    }
  }

  async disconnectServer(serverId: string): Promise<void> {
    const managed = this.clients.get(serverId);
    if (!managed) return;

    try {
      await managed.client.close();
      this.clients.delete(serverId);
      this.invalidateToolCatalog();
    } catch (err) {
      this.logger.warn(
        `[${serverId}] Error during disconnect: remote operation failed`,
      );
    }
  }

  async reconnectServer(serverId: string): Promise<void> {
    const managed = this.clients.get(serverId);
    if (!managed) throw new Error(`Server ${serverId} not found`);

    const config = managed.config;
    await this.disconnectServer(serverId);
    await this.connectServer(config);
  }
}
