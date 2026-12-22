import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { collectMcpTools, traceMcpOperation } from '@ocean/core';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv-provider.js';
import type { JsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/types.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { configFile, mutateServers } from './config-store.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { homedir } from 'node:os';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { CliConfig } from '../types.js';

export interface McpServerEntry {
  id: string;
  name: string;
  command: string;
  type?: 'stdio' | 'http' | 'sse';
  headers?: Record<string,string>;
  url?: string;
  args: string[];
  env?: Record<string, string>;
  enabled?: boolean;
}

interface McpConfigFile {
  mcpServers: McpServerEntry[];
}

export interface McpToolDefinition {
  name: string;
  description: string;
  server: string;
  inputSchema: Record<string, unknown>;
  /** Compiled server schema, shared by model input validation and dispatch. */
  validateInput: JsonSchemaValidator<unknown>;
}

/**
 * MCP Client Manager for CLI
 * Discovers and connects to MCP servers, exposes tools to AI
 */
export class McpClientManager {
  private clients = new Map<string, Client>();
  private toolRoutes = new Map<string, { serverId: string; toolName: string }>();
  private validators = new Map<string, JsonSchemaValidator<unknown>>();
  private config: McpConfigFile | null = null;
  private origins = new Map<string, { scope: string; file: string; trusted: boolean }>();
  private readonly sdkTransports = new Map<string, () => Transport>();

  private discoveryTail: Promise<void> = Promise.resolve();
  private readonly diagnostics = new Map<string, { serverId: string; state: string }>();
  private readonly cliConfig: CliConfig;
  constructor(
    config: CliConfig,
    private readonly verifyWorkspaceTrust?: () => void,
    /** Home holding ~/.ocean/mcp.json; defaults to the OS home. */
    private readonly home: string = homedir(),
  ) { this.cliConfig = structuredClone(config); }
  getDiagnostics() { return [...this.diagnostics.values()].map(item => ({ ...item })); }
  private diagnose(serverId: string, error: unknown, fallback: string) {
    const status = (error as any)?.status ?? (error as any)?.code;
    const state = status === 401 || status === 403 ? 'authentication_failed' : fallback;
    this.diagnostics.set(serverId, { serverId, state });
  }

  /**
   * Load MCP config from config file
   */
  async loadConfig(configPath?: string) {
    this.verifyWorkspaceTrust?.();
    await this.disconnectAll();
    this.config = null;
    this.origins.clear();
    this.diagnostics.clear();
    this.sdkTransports.clear();
    const workspace = path.resolve(this.cliConfig.workspacePath ?? process.cwd());
    const oceanRoot = findRoot(workspace);
    const candidates = configPath ? [{ file: configPath, scope: 'Explicit', trusted: true }] : [
      { file: path.join(this.home, '.ocean', 'mcp.json'), scope: 'User', trusted: true },
      { file: path.join(workspace, '.ocean', 'mcp.json'), scope: 'Project', trusted: false },
      { file: configFile('local', workspace, this.home), scope: 'Local', trusted: true },
    ];
    const merged = new Map<string, McpServerEntry>();
    for (const origin of candidates) {
      if (!fs.existsSync(origin.file)) continue;
      const info = fs.lstatSync(origin.file);
      if (!info.isFile() || info.isSymbolicLink() || info.size > 256 * 1024) throw new Error('Unsafe MCP configuration');
      if (origin.trusted && origin.scope !== 'Explicit' && (info.mode & 0o077)) throw new Error('Personal MCP credentials require private file permissions');
      const config = normalizeMcpConfig(JSON.parse(fs.readFileSync(origin.file, 'utf8')));
      for (const server of config.mcpServers) {
        this.origins.set(server.id, origin);
        merged.set(server.id, { ...server, enabled: origin.trusted && server.enabled === true });
      }
    }
    this.config = { mcpServers: [...merged.values()] };
    if (oceanRoot) {
      const env = { ...process.env, OCEAN_ROOT: oceanRoot, GATEWAY_ROOT: process.env.GATEWAY_ROOT || path.join(oceanRoot, 'apps', 'gateway') };
      this.config.mcpServers = this.config.mcpServers.map(s => ({ ...s, command: replaceEnvVars(s.command, env), args: s.args.map(a => replaceEnvVars(a, env)) }));
    }
  }

  getManagedServers() {
    return this.getServerStatuses().map(status => {
      const server = this.config!.mcpServers.find(s => s.id === status.name)!;
      const origin = this.origins.get(status.name);
      return { ...status, scope: origin?.scope ?? 'SDK', file: origin?.file ?? '', transport: this.sdkTransports.has(status.name) ? 'sdk' : server.type ?? 'stdio', trusted: origin?.trusted ?? this.sdkTransports.has(status.name),
        tools: [...this.toolRoutes.entries()].filter(([, route]) => route.serverId === status.name).map(([name]) => name) };
    });
  }

  addSdkServers(names: readonly string[], transport: (name: string) => Transport): void {
    if (!this.config) throw new Error('Load MCP configuration before adding SDK servers.');
    const reserved = new Set(this.config.mcpServers.map(server => server.id));
    for (const name of names) {
      if (reserved.has(name)) throw new Error(`MCP server already configured: ${name}`);
      reserved.add(name);
    }
    for (const name of names) {
      this.sdkTransports.set(name, () => transport(name));
      this.config.mcpServers.push({ id: name, name, command: '', args: [], enabled: true });
    }
  }

  async replaceSdkServers(names: readonly string[], transport: (name: string) => Transport) {
    if (!this.config) throw new Error('Load MCP configuration before changing SDK servers.');
    const next = new Set(names);
    const removed = [...this.sdkTransports.keys()].filter(name => !next.has(name));
    for (const name of removed) {
      await this.disconnectServer(name);
      this.sdkTransports.delete(name);
      this.diagnostics.delete(name);
    }
    this.config.mcpServers = this.config.mcpServers.filter(server => !removed.includes(server.id));
    const added: string[] = [];
    const errors: Record<string, string> = Object.create(null);
    for (const name of next) {
      if (this.sdkTransports.has(name)) continue;
      if (this.config.mcpServers.some(server => server.id === name)) {
        errors[name] = 'MCP server already configured.';
        continue;
      }
      this.addSdkServers([name], transport);
      added.push(name);
    }
    return { added, removed, errors };
  }

  getServerStatuses() {
    return (this.config?.mcpServers ?? []).map(server => {
      const state = this.diagnostics.get(server.id)?.state;
      const status = server.enabled !== true ? 'disabled'
        : state === 'authentication_failed' ? 'needs-auth'
        : state && state !== 'connected' ? 'failed'
        : this.clients.has(server.id) ? 'connected' : 'pending';
      const serverInfo = this.clients.get(server.id)?.getServerVersion();
      return { name: server.id, status, ...(serverInfo && { serverInfo: { name: serverInfo.name, version: serverInfo.version } }) };
    });
  }

  async configureServer(id: string, enabled?: boolean): Promise<void> {
    this.verifyWorkspaceTrust?.();
    const server = this.config?.mcpServers.find(entry => entry.id === id);
    if (!server) throw new Error(`Unknown MCP server: ${id}`);
    if (enabled !== false && !this.origins.get(id)?.trusted && !this.sdkTransports.has(id)) throw new Error('The MCP server is configured by an untrusted workspace.');
    if (enabled === undefined && server.enabled !== true) throw new Error('Enable the MCP server before reconnecting.');
    if (enabled !== undefined) {
      const origin = this.origins.get(id);
      if (origin?.trusted && origin.scope !== 'Explicit') mutateServers(origin.file, entries => entries.map(entry => entry.id === id ? {...entry, enabled} : entry));
      server.enabled = enabled;
    }
    await this.disconnectServer(id);
    this.diagnostics.delete(id);
    if (server.enabled !== true) return;
    try {
      await this.connectServer(server);
    } catch (error) {
      this.diagnose(id, error, 'connection_failed');
    }
  }

  private async disconnectServer(id: string): Promise<void> {
    const client = this.clients.get(id);
    this.clients.delete(id);
    this.clearServerRoutes(id);
    await client?.close().catch(() => {});
  }

  private clearServerRoutes(id: string): void {
    for (const [name, route] of this.toolRoutes) {
      if (route.serverId !== id) continue;
      this.toolRoutes.delete(name);
      this.validators.delete(name);
    }
  }

  /** Child-owned connection set: approve immutable configs before transport startup. */
  async connectScopedServers(servers: readonly McpServerEntry[], authorize: (server: McpServerEntry) => Promise<boolean>, signal?: AbortSignal): Promise<void> {
    if (this.config || this.clients.size) throw new Error('Scoped MCP requires a fresh manager');
    this.verifyWorkspaceTrust?.();
    const entries = structuredClone([...servers]);
    try {
      for (const server of entries) {
        signal?.throwIfAborted();
        if (server.enabled === false || !await authorize(structuredClone(server))) throw new Error('Inline MCP connection was not authorized: ' + server.id);
      }
      this.config = { mcpServers: entries.map(server => ({ ...server, enabled: true })) };
      for (const server of this.config.mcpServers) await this.connectServer(server, signal);
      signal?.throwIfAborted();
    } catch (error) { await this.disconnectAll(); this.config = null; throw error; }
  }

  /**
   * Connect to all enabled MCP servers
   */
  async connectAll() {
    this.verifyWorkspaceTrust?.();
    if (!this.config) {
      await this.loadConfig();
    }

    // Starting an MCP command executes local code. Require explicit opt-in in project config.
    const servers = this.config!.mcpServers.filter((server) => server.enabled === true);

    for (const server of servers) {
      try {
        await this.connectServer(server);
      } catch (err: any) {
        this.diagnose(server.id, err, 'connection_failed');
        console.warn('[MCP] Connection failed; inspect getDiagnostics().');
      }
    }
  }

  /**
   * Connect to a single MCP server
   */
  private async connectServer(server: McpServerEntry, signal?: AbortSignal) {
    signal?.throwIfAborted();
    this.verifyWorkspaceTrust?.();
    const resolvedArgs = server.args.map(arg =>
      replaceEnvVars(arg, process.env)
    );

    const resolvedEnv: Record<string, string> = {};
    for (const [key, value] of Object.entries(server.env || {})) {
      resolvedEnv[key] = replaceEnvVars(value, process.env);
    }

    if (this.clients.has(server.id)) return;
    const headers = Object.fromEntries(Object.entries(server.headers ?? {}).map(([k,v])=>[k,replaceEnvVars(v,process.env)]));
    const transport = this.sdkTransports.get(server.id)?.() ?? (server.type === 'sse' ? new SSEClientTransport(new URL(server.url!), {requestInit:{headers}}) : server.type === 'http'
      ? new StreamableHTTPClientTransport(new URL(server.url!), {requestInit:{headers}})
      : new StdioClientTransport({
      command: replaceEnvVars(server.command, process.env),
      args: resolvedArgs,
      env: resolvedEnv,
      cwd: this.cliConfig.workspacePath ?? process.cwd(),
      // Reference services/mcp/client.ts: never attach a stdio server's
      // stderr to the interactive terminal. It must not write escape codes
      // or share the foreground terminal while being terminated/restarted.
      stderr: 'pipe',
    }));
    // Drain the SDK's stderr PassThrough from before connect so a noisy
    // server cannot block startup or shutdown. Do not expose raw server
    // output (which may contain credentials) to the terminal renderer.
    if (transport instanceof StdioClientTransport) transport.stderr?.on('data', () => {});

    const client = new Client(
      { name: `ocean-cli-mcp-${server.id}`, version: '1.0.0' },
      { capabilities: {} }
    );

    try {
      await traceMcpOperation('cli', 'connect', () => client.connect(transport, { timeout: 10_000, signal }), signal);
      if (client.getServerCapabilities()?.tools) await traceMcpOperation('cli', 'list_tools', () => client.listTools({}, { timeout: 10_000, signal }), signal);
      signal?.throwIfAborted();
      this.clients.set(server.id, client);
      client.onclose = () => {
        if (this.clients.get(server.id) !== client) return;
        this.clients.delete(server.id);
        this.clearServerRoutes(server.id);
        this.diagnostics.set(server.id, { serverId: server.id, state: 'connection_failed' });
      };
    } catch (error) {
      await client.close().catch(() => {});
      throw error;
    }
    this.diagnostics.set(server.id, { serverId: server.id, state: 'connected' });
    console.error(`[MCP] Connected to ${server.name}`);
  }

  /**
   * Get all tools from all connected MCP servers
   */
  getAllTools(): Promise<McpToolDefinition[]> {
    // One discovery owner at a time. Never expose a partially compiled
    // catalog or clear another caller's routes while discovery is in flight.
    const next = this.discoveryTail.then(() => this.discoverTools());
    this.discoveryTail = next.then(() => undefined, () => undefined);
    return next;
  }

  private async discoverTools(): Promise<McpToolDefinition[]> {
    this.verifyWorkspaceTrust?.();
    const candidates = new Map<string, { client: Client; definitions: Array<{ definition: McpToolDefinition; remoteName: string }> }>();
    for (const [serverId, client] of [...this.clients]) {
      if (!client.getServerCapabilities()?.tools) continue;
      try {
        const discovered = await collectMcpTools(cursor => traceMcpOperation('cli', 'list_tools', () => client.listTools({ cursor }, { timeout: 10_000 })));
        const names = new Set<string>();
        const definitions = discovered.map(tool => {
          const toolName = tool.name;
          if (!/^[a-zA-Z0-9_-]+$/.test(toolName) || tool.inputSchema?.type !== 'object') throw new Error('Invalid MCP tool schema or name');
          const publicName = `mcp__${serverId}__${toolName}`;
          if (names.has(publicName)) throw new Error('Ambiguous MCP tool name');
          names.add(publicName);
          const validateInput = new AjvJsonSchemaValidator().getValidator(tool.inputSchema);
          return { remoteName: toolName, definition: {
            name: publicName, description: tool.description || '', server: serverId,
            inputSchema: tool.inputSchema as Record<string, unknown>, validateInput,
          } };
        });
        if (this.clients.get(serverId) !== client) continue;
        candidates.set(serverId, { client, definitions });
        this.diagnostics.set(serverId, { serverId, state: 'connected' });
      } catch (error) {
        if (this.clients.get(serverId) === client) {
          this.clearServerRoutes(serverId);
          this.diagnose(serverId, error, 'discovery_failed');
        }
      }
    }

    // A namespace collision can involve two different servers when either
    // name contains "__". Quarantine both rather than routing ambiguously.
    const owners = new Map<string, string>();
    const ambiguous = new Set<string>();
    for (const [serverId, { client, definitions }] of candidates) {
      if (this.clients.get(serverId) !== client) continue;
      for (const { definition } of definitions) {
        const previous = owners.get(definition.name);
        if (previous !== undefined) { ambiguous.add(previous); ambiguous.add(serverId); }
        else owners.set(definition.name, serverId);
      }
    }
    this.verifyWorkspaceTrust?.();
    const tools: McpToolDefinition[] = [];
    this.toolRoutes.clear();
    this.validators.clear();
    for (const [serverId, { client, definitions }] of candidates) {
      if (this.clients.get(serverId) !== client) continue;
      if (ambiguous.has(serverId)) {
        this.diagnose(serverId, new Error('Ambiguous MCP tool name'), 'discovery_failed');
        continue;
      }
      for (const { definition, remoteName } of definitions) {
        this.toolRoutes.set(definition.name, { serverId, toolName: remoteName });
        this.validators.set(definition.name, definition.validateInput);
        tools.push(definition);
      }
    }
    return tools;
  }

  /**
   * Call a tool on an MCP server
   */
  async callTool(toolName: string, args: Record<string, any>, options: { signal?: AbortSignal } = {}) {
    this.verifyWorkspaceTrust?.();
    options.signal?.throwIfAborted();
    const route = this.toolRoutes.get(toolName);
    if (!route) throw new Error(`Unknown MCP tool: ${toolName}`);
    const validate = this.validators.get(toolName);
    if (!validate) throw new Error(`Missing MCP input validator: ${toolName}`);
    const validation = validate(args);
    if (!validation.valid) throw new Error(`Invalid MCP tool arguments: ${validation.errorMessage}`);
    const { serverId, toolName: remoteToolName } = route;
    const client = this.clients.get(serverId);
    if (!client) {
      throw new Error(`MCP server not connected: ${serverId}`);
    }

    try {
    const result = await traceMcpOperation('cli', 'call_tool', () => client.callTool({
      name: remoteToolName,
      arguments: args,
    }, undefined, { signal: options.signal, timeout: 60_000 }), options.signal);

    return result;
    } catch (error) {
      throw new Error(`MCP execution outcome unknown; do not automatically retry ${toolName}: remote connection failed`);
    }
  }

  listPromptServers(): string[] {
    return [...this.clients.entries()].filter(([,client]) => client.getServerCapabilities()?.prompts).map(([id])=>id);
  }

  private promptClient(serverId: string): Client {
    this.verifyWorkspaceTrust?.();
    const client = this.clients.get(serverId);
    if (!client?.getServerCapabilities()?.prompts) throw Error('MCP server does not expose prompts: ' + serverId);
    return client;
  }

  async listPrompts(serverId: string, cursor?: string, signal?: AbortSignal) {
    const client = this.promptClient(serverId);
    const result = await traceMcpOperation('cli', 'list_prompts', () => client.listPrompts(cursor ? {cursor} : {}, {signal,timeout:10_000}), signal);
    if (this.promptClient(serverId) !== client) throw Error('MCP prompt connection changed');
    signal?.throwIfAborted();
    return result;
  }

  async getPrompt(serverId: string, name: string, args: Record<string,string>, signal?: AbortSignal) {
    const client = this.promptClient(serverId);
    const result = await traceMcpOperation('cli', 'get_prompt', () => client.getPrompt({name,arguments:args},{signal,timeout:10_000}), signal);
    if (this.promptClient(serverId) !== client) throw Error('MCP prompt connection changed');
    signal?.throwIfAborted();
    return result;
  }

  listResourceServers(): string[] {
    return [...this.clients.entries()]
      .filter(([, client]) => client.getServerCapabilities()?.resources)
      .map(([id]) => id);
  }

  async listResources(serverId: string, cursor?: string, signal?: AbortSignal) {
    const client = this.resourceClient(serverId);
    return traceMcpOperation('cli', 'list_resources', () => client.listResources(cursor ? { cursor } : {}, { signal, timeout: 10_000 }), signal);
  }

  async listResourceTemplates(serverId: string, cursor?: string, signal?: AbortSignal) {
    const client = this.resourceClient(serverId);
    return traceMcpOperation('cli', 'list_resource_templates', () => client.listResourceTemplates(cursor ? { cursor } : {}, { signal, timeout: 10_000 }), signal);
  }

  async readResource(serverId: string, uri: string, signal?: AbortSignal) {
    const client = this.resourceClient(serverId);
    return traceMcpOperation('cli', 'read_resource', () => client.readResource({ uri }, { signal, timeout: 10_000 }), signal);
  }

  private resourceClient(serverId: string): Client {
    this.verifyWorkspaceTrust?.();
    const client = this.clients.get(serverId);
    if (!client?.getServerCapabilities()?.resources) {
      throw new Error(`MCP server does not expose resources: ${serverId}`);
    }
    return client;
  }

  /**
   * Disconnect all MCP servers
   */
  async disconnectAll() {
    for (const id of this.clients.keys()) await this.disconnectServer(id);
    this.validators.clear();
    this.toolRoutes.clear();
  }
}

function replaceEnvVars(str: string, env: NodeJS.ProcessEnv): string {
  return str.replace(/\$\{(\w+)\}/g, (_, key) => env[key] || '');
}

export function normalizeMcpConfig(value: unknown): McpConfigFile {
  if (!value || typeof value !== 'object' || !('mcpServers' in value)) {
    throw new Error('MCP config must contain mcpServers');
  }
  const source = (value as { mcpServers: unknown }).mcpServers;
  const entries: Array<[string, any]> = Array.isArray(source)
    ? source.map((entry: any) => [String(entry?.id ?? ''), entry])
    : source && typeof source === 'object'
      ? Object.entries(source)
      : [];
  if (!Array.isArray(source) && (!source || typeof source !== 'object')) {
    throw new Error('MCP mcpServers must be an array or object');
  }

  const ids = new Set<string>();
  const mcpServers = entries.map(([key, raw]: [string, any]) => {
    const id = raw?.id || key;
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(id) || ids.has(id)) {
      throw new Error(`MCP server id is invalid or duplicated: ${id}`);
    }
    ids.add(id);
    if (raw?.type !== undefined && !['stdio', 'http', 'sse', 'streamable-http'].includes(raw.type)) throw new Error('Unsupported MCP transport');
    if (['http','sse','streamable-http'].includes(raw?.type)) {
      const url = new URL(raw.url);
      if (url.username || url.password || (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))) throw new Error('Unsafe MCP HTTP URL');
    }
    if (!['http','sse','streamable-http'].includes(raw?.type) && (typeof raw?.command !== 'string' || !raw.command.trim())) {
      throw new Error(`MCP server ${id} must define a stdio command`);
    }
    if (raw.enabled !== undefined && typeof raw.enabled !== 'boolean') {
      throw new Error(`MCP server ${id} enabled must be a boolean`);
    }
    if (raw.args !== undefined && (!Array.isArray(raw.args) || raw.args.some((arg: unknown) => typeof arg !== 'string'))) {
      throw new Error(`MCP server ${id} args must be an array of strings`);
    }
    const env = raw.env ?? {};
    if (!env || typeof env !== 'object' || Array.isArray(env)
      || Object.values(env).some((item) => typeof item !== 'string')) {
      throw new Error(`MCP server ${id} env must contain string values`);
    }
    const headers = raw.headers ?? {};
    if (!headers || typeof headers !== 'object' || Array.isArray(headers) || Object.values(headers).some(v=>typeof v!=='string')) throw new Error('Invalid MCP headers');
    return {
      id,
      headers,
      name: typeof raw.name === 'string' && raw.name.trim() ? raw.name : id,
      type: raw.type === 'streamable-http' ? 'http' : raw.type ?? 'stdio',
      url: raw.url,
      command: raw.command ?? '',
      args: raw.args ?? [],
      env: env as Record<string, string>,
      enabled: raw.enabled,
    };
  });
  return { mcpServers };
}

/**
 * Find the Ocean project root by walking up the directory tree
 */
function findRoot(startDir: string): string | null {
  let current = startDir;
  while (true) {
    if (fs.existsSync(path.join(current, 'pnpm-workspace.yaml')) && fs.existsSync(path.join(current, 'apps', 'gateway'))) {
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return null;
}
