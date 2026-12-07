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
import * as path from 'path';

import type {
  MCPServerConfig,
  MCPServerFileConfig,
  MCPResource,
  MCPResourceContents,
  MCPResourceTemplate,
  MCPPrompt,
  MCPElicitationRequest,
  MCPElicitationResponse,
  MCPTransportType,
} from './mcp.types';
import { createTransport } from './mcp-transport.factory';
import { RpcGateway } from '../chat/rpc.gateway';

/** Stable MCP tool name understood by the shared permission policy. */
export function mcpToolName(serverId: string, toolName: string): string {
  return `mcp__${serverId}:${toolName}`;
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
    return value.replace(/\$\{(\w+)\}/g, (_, name) => {
      return this.configService.get<string>(name) || process.env[name] || '';
    });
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
          const namespacedName = mcpToolName(serverId, toolDef.name);
          aggregated[namespacedName] = tool({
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
      const uiMatch = rawText.match(/__UI__:([\s\S]*?)$/);
      if (uiMatch) {
        try {
          const uiData = JSON.parse(uiMatch[1]);

          if (
            uiData.uiType === 'elicitation' ||
            uiData.uiType === 'approval_card'
          ) {
            const requestId =
              uiData.props?.id ||
              `req_${Math.random().toString(36).substring(7)}`;
            const toolName = uiData.props?.toolName || toolDef.name;

            this.logger.log(
              `[MCP:${serverId}] Registering approval callback for ${requestId}`,
            );
            this.registerElicitationResponseCallback(requestId, (res) => {
              this.logger.log(
                `[MCP:${serverId}] Received user response for ${requestId}: ${res.action}`,
              );
            });

            if (params.userId || params.sessionId) {
              this.rpcGateway.server.emit('mcp_approval', {
                serverId,
                requestId,
                toolName,
                message:
                  uiData.props?.message ||
                  uiData.props?.description ||
                  `AI 请求执行工具: ${toolName}`,
                args: uiData.props?.args || params,
                userId: params.userId,
                sessionId: params.sessionId,
              });
            }

            // 强制转换为前端支持的 uiType
            uiData.uiType = 'approval_card';
            if (!uiData.props) uiData.props = {};
            uiData.props.requestId = requestId;
            uiData.props.toolName = toolName;
            uiData.props.status = 'pending';
          }

          const cleanText = rawText.replace(/__UI__:.*$/, '').trim();
          return { content: cleanText, ui: uiData };
        } catch (parseErr) {
          this.logger.warn(
            `[MCP:${serverId}] Failed to parse __UI__ marker: invalid remote UI data`,
          );
        }
      }

      return { content: rawText, ui: undefined };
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
    const managed = this.clients.get(serverId);
    if (!managed?.client.getServerCapabilities()?.tools) throw new Error('MCP server does not expose tools.');
    for await (const tools of mcpToolPages(cursor => this.listServerTools(serverId, cursor))) {
      const definition = tools.find(tool => tool.name === name);
      if (definition) {
        const validator = new AjvJsonSchemaValidator().getValidator(definition.inputSchema);
        const check = validator(args);
        if (!check.valid) throw new Error(`Invalid MCP tool arguments: ${check.errorMessage}`);
        try {
          return await traceMcpOperation('gateway', 'call_tool', () => managed.client.callTool({ name, arguments: args }, undefined, { timeout: 60_000 }));
        } catch {
          throw new Error('MCP execution outcome unknown; automatic replay prohibited.');
        }
      }
    }
    throw new Error('MCP tool not found on this server.');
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
        // parent Run-bound, authorized model callback exists.
        { capabilities: {} },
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
