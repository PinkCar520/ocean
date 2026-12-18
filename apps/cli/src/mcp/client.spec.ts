import { describe, expect, it, vi } from 'vitest';
import { trace, context } from '@opentelemetry/api';
import { NodeTracerProvider } from '@opentelemetry/sdk-trace-node';
import { SimpleSpanProcessor, InMemorySpanExporter } from '@opentelemetry/sdk-trace-base';
import { McpClientManager, normalizeMcpConfig } from './client.js';
import { toAgentToolSet } from '../tools/index.js';
import { createCliToolHost } from '@ocean/local-tools/tools/core-tool-adapter.js';

describe('CLI MCP manager', () => {
  it('accepts both MCP config layouts and defaults servers to untrusted', () => {
    const normalized = normalizeMcpConfig({
      mcpServers: {
        docs: { command: 'node', args: ['server.js'] },
        trusted: { command: 'node', enabled: true },
      },
    });
    expect(normalized.mcpServers).toMatchObject([
      { id: 'docs', name: 'docs', args: ['server.js'], enabled: undefined },
      { id: 'trusted', name: 'trusted', enabled: true },
    ]);
    expect(normalizeMcpConfig({ mcpServers: [
      { id: 'legacy', name: 'Legacy', command: 'node', args: [], enabled: true },
    ] }).mcpServers[0].name).toBe('Legacy');
    expect(() => normalizeMcpConfig({ mcpServers: { bad: { args: [] } } })).toThrow('stdio command');
  });

  it('refuses to enable or reconnect untrusted executable configuration', async () => {
    const manager = new McpClientManager({});
    (manager as any).config = normalizeMcpConfig({ mcpServers: {
      docs: { command: 'untrusted-command', enabled: false },
    } });
    expect(manager.getServerStatuses()).toEqual([{ name: 'docs', status: 'disabled' }]);
    await expect(manager.configureServer('docs', true)).rejects.toThrow('untrusted workspace');
    await expect(manager.configureServer('docs')).rejects.toThrow('untrusted workspace');
    expect(manager.getServerStatuses()).toEqual([{ name: 'docs', status: 'disabled' }]);
  });

  it('accepts Streamable HTTP and rejects unsafe remote URLs', () => {
    expect(normalizeMcpConfig({ mcpServers: { remote: { type: 'http', url: 'https://example.com/mcp' } } }).mcpServers[0]).toMatchObject({ type: 'http', url: 'https://example.com/mcp' });
    expect(() => normalizeMcpConfig({ mcpServers: { remote: { type: 'http', url: 'http://example.com/mcp' } } })).toThrow();
  });

  it('discovers schemas and routes namespaced tool names with cancellation', async () => {
    const callTool = vi.fn().mockResolvedValue({ content: [{ type: 'text', text: 'ok' }] });
    const manager = new McpClientManager({} as any);
    (manager as any).clients.set('docs', {
      getServerCapabilities: () => ({ tools: {} }),
      listTools: async () => ({
        tools: [{
          name: 'search__docs',
          description: 'Search docs',
          inputSchema: { type: 'object', properties: { query: { type: 'string' } } },
        }],
      }),
      callTool,
    });

    const definitions = await manager.getAllTools();
    const signal = new AbortController().signal;
    await manager.callTool(definitions[0].name, { query: 'run' }, { signal });

    expect(definitions[0]).toMatchObject({
      name: 'mcp__docs__search__docs',
      inputSchema: { type: 'object' },
    });
    expect(callTool).toHaveBeenCalledWith(
      { name: 'search__docs', arguments: { query: 'run' } },
      undefined,
      { signal, timeout: 60_000 },
    );
  });
});

import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createServer } from 'node:http';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { ListToolsRequestSchema, CallToolRequestSchema } from '@modelcontextprotocol/sdk/types.js';

it('connects to a real stdio MCP server, discovers and calls its tool', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ocean-mcp-'));
  const manager = new McpClientManager({ workspacePath: process.cwd() } as any);
  const exporter = new InMemorySpanExporter();
  const tracer = new NodeTracerProvider({ spanProcessors: [new SimpleSpanProcessor(exporter)] });
  tracer.register();
  try {
    const config = join(root, 'mcp.json');
    await writeFile(config, JSON.stringify({ mcpServers: { echo: { command: process.execPath, args: [resolve('src/mcp/fixtures/echo.mjs')], enabled: true } } }));
    await manager.loadConfig(config);
    await manager.connectAll();
    expect((await manager.getAllTools()).map((tool) => tool.name)).toEqual(['mcp__echo__echo']);
    await expect(manager.callTool('mcp__echo__echo', { text: 42 })).rejects.toThrow('Invalid MCP tool arguments');
    expect(await manager.callTool('mcp__echo__echo', { text: 'hello' })).toMatchObject({ content: [{ text: 'hello' }] });
    const host = createCliToolHost(await toAgentToolSet({ cwd: root, userId: 'tester', sessionId: 'mcp-core-test' }, manager));
    const descriptor = host.resolveTool('mcp__echo__echo')!;
    await expect(descriptor.validate({ text: 42 })).rejects.toThrow('Invalid input');
    const input = await descriptor.validate({ text: 'core-validation' });
    await expect(host.host.execute({ id: 'mcp-core', runId: 'run', toolName: 'mcp__echo__echo', input, inputDigest: 'test', host: 'local' })).resolves.toMatchObject({ content: [{ text: 'core-validation' }] });
    await expect(manager.callTool('mcp__unknown__echo', {})).rejects.toThrow('Unknown MCP tool');
    expect(manager.getServerStatuses()).toMatchObject([{ name: 'echo', status: 'connected' }]);
    await manager.configureServer('echo', false);
    expect(manager.getServerStatuses()).toEqual([{ name: 'echo', status: 'disabled' }]);
    await expect(manager.callTool('mcp__echo__echo', { text: 'disabled' })).rejects.toThrow('Unknown MCP tool');
    await manager.configureServer('echo', true);
    await manager.configureServer('echo');
    expect((await manager.getAllTools()).map(tool => tool.name)).toEqual(['mcp__echo__echo']);
    expect(await manager.callTool('mcp__echo__echo', { text: 'reconnected' })).toMatchObject({ content: [{ text: 'reconnected' }] });
    const reopened = createCliToolHost(await toAgentToolSet({ cwd: root, userId: 'tester', sessionId: 'mcp-core-test' }, manager));
    const valid = await reopened.resolveTool('mcp__echo__echo')!.validate({ text: 'core-reconnected' });
    await expect(reopened.host.execute({ id: 'mcp-reconnected', runId: 'run', toolName: 'mcp__echo__echo', input: valid, inputDigest: 'test', host: 'local' })).resolves.toMatchObject({ content: [{ text: 'core-reconnected' }] });
    await tracer.forceFlush();
    const spans = exporter.getFinishedSpans().map(span => ({ name: span.name, attrs: span.attributes, events: span.events }));
    const calls = spans.filter(span => span.name === 'ocean.mcp.call_tool');
    expect(calls).toHaveLength(4);
    for (const call of calls) expect(call.attrs).toMatchObject({ 'ocean.host': 'cli', 'ocean.operation.outcome': 'succeeded' });
    expect(spans.some(span => span.name === 'ocean.mcp.connect')).toBe(true);
    expect(spans.some(span => span.name === 'ocean.mcp.list_tools')).toBe(true);
    for (const secret of ['core-validation', 'core-reconnected', 'mcp__echo__echo', 'echo.mjs', root]) expect(JSON.stringify(spans)).not.toContain(secret);
  } finally {
    try { await manager.disconnectAll(); } finally {
      try { await tracer.shutdown(); } finally { trace.disable(); context.disable(); await rm(root, { recursive: true, force: true }); }
    }
  }
});

it('connects to a real Streamable HTTP MCP server and returns results', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ocean-mcp-http-'));
  const transports: StreamableHTTPServerTransport[] = [];
  const http = createServer(async (req, res) => {
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    transports.push(transport);
    const server = new Server({ name: 'echo-http', version: '1' }, { capabilities: { tools: {} } });
    server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [{ name: 'echo', inputSchema: { type: 'object' } }] }));
    server.setRequestHandler(CallToolRequestSchema, async () => ({ content: [{ type: 'text', text: 'http-ok' }] }));
    await server.connect(transport);
    await transport.handleRequest(req, res);
  });
  const manager = new McpClientManager({ workspacePath: process.cwd() } as any);
  try {
    await new Promise<void>((resolve, reject) => { http.once('error', reject); http.listen(0, '127.0.0.1', resolve); });
    const address = http.address() as { port: number };
    const config = join(root, 'mcp.json');
    await writeFile(config, JSON.stringify({ mcpServers: { remote: { type: 'http', url: `http://127.0.0.1:${address.port}/mcp`, enabled: true } } }));
    await manager.loadConfig(config);
    await manager.connectAll();
    expect(await manager.getAllTools()).toHaveLength(1);
    expect(await manager.callTool('mcp__remote__echo', {})).toMatchObject({ content: [{ text: 'http-ok' }] });
  } finally {
    await manager.disconnectAll();
    for (const transport of transports) await transport.close();
    http.closeAllConnections();
    await new Promise<void>((resolve) => http.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
});

it('does not retry calls with an unknown execution outcome', async () => {
  const manager = new McpClientManager({} as any);
  const callTool = vi.fn().mockRejectedValue(new Error('connection lost'));
  (manager as any).clients.set('test', { getServerCapabilities: () => ({ tools: {} }), listTools: async () => ({ tools: [{ name: 'write', inputSchema: { type: 'object' } }] }), callTool });
  await manager.getAllTools();
  await expect(manager.callTool('mcp__test__write', {})).rejects.toThrow('outcome unknown');
  expect(callTool).toHaveBeenCalledTimes(1);
});

it('isolates manager routes and never dispatches an already cancelled call', async () => {
  const first = new McpClientManager({ userId: 'alice', workspacePath: '/alice' } as any);
  const second = new McpClientManager({ userId: 'bob', workspacePath: '/bob' } as any);
  const callTool = vi.fn();
  (first as any).clients.set('private', { getServerCapabilities: () => ({ tools: {} }), listTools: async () => ({ tools: [{ name: 'write', inputSchema: { type: 'object' } }] }), callTool });
  await first.getAllTools();
  expect(await second.getAllTools()).toEqual([]);
  await expect(second.callTool('mcp__private__write', {})).rejects.toThrow('Unknown');
  const controller = new AbortController();
  controller.abort();
  await expect(first.callTool('mcp__private__write', {}, { signal: controller.signal })).rejects.toThrow();
  expect(callTool).not.toHaveBeenCalled();
});

it('diagnoses discovery failures without exposing server tokens', async () => {
 const manager = new McpClientManager({ userId: 'alice', workspacePath: '/alice' } as any);
 (manager as any).clients.set('private', { getServerCapabilities: () => ({ tools: {} }), listTools: async () => { throw Object.assign(new Error('Bearer secret-token'), { status: 401 }); } });
 expect(await manager.getAllTools()).toEqual([]);
 expect(manager.getDiagnostics()).toMatchObject([{ serverId: 'private', state: 'authentication_failed' }]);
 expect(JSON.stringify(manager.getDiagnostics())).not.toContain('secret-token');
});


it('discovers resources without calling listTools on resource-only servers', async () => {
  const manager = new McpClientManager({} as any);
  const listTools = vi.fn();
  const listResources = vi.fn().mockResolvedValue({ resources: [{ uri: 'fixture://docs', name: 'docs' }] });
  (manager as any).clients.set('resources', { getServerCapabilities: () => ({ resources: {} }), listTools, listResources });
  expect(await manager.getAllTools()).toEqual([]);
  expect(listTools).not.toHaveBeenCalled();
  expect(manager.listResourceServers()).toEqual(['resources']);
  expect(await manager.listResources('resources')).toMatchObject({ resources: [{ uri: 'fixture://docs' }] });
});

it('pages through resource templates and reads an expanded URI over stdio', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ocean-mcp-resources-'));
  const manager = new McpClientManager({ workspacePath: process.cwd() } as any);
  try {
    const config = join(root, 'mcp.json');
    await writeFile(config, JSON.stringify({
      mcpServers: { docs: { command: process.execPath, args: [resolve('src/mcp/fixtures/resources.mjs')], enabled: true } },
    }));
    await manager.loadConfig(config);
    await manager.connectAll();
    expect(await manager.getAllTools()).toEqual([]);
    expect(manager.listResourceServers()).toEqual(['docs']);
    const first = await manager.listResourceTemplates('docs');
    expect(first).toMatchObject({ nextCursor: 'next', resourceTemplates: [{ uriTemplate: 'fixture://docs/{id}' }] });
    const second = await manager.listResourceTemplates('docs', first.nextCursor);
    expect(second.resourceTemplates).toMatchObject([{ uriTemplate: 'fixture://archive/{id}' }]);
    const uri = first.resourceTemplates[0].uriTemplate.replace('{id}', '42');
    expect(await manager.readResource('docs', uri)).toEqual({ contents: [{ uri, text: 'Fixture document' }] });
  } finally {
    await manager.disconnectAll();
    await rm(root, { recursive: true, force: true });
  }
});


it('registers tools returned on subsequent catalog pages', async () => {
  const manager = new McpClientManager({} as any);
  const definition = (name: string) => ({ name, inputSchema: { type: 'object' } });
  const listTools = vi.fn()
    .mockResolvedValueOnce({ tools: [definition('first')], nextCursor: 'page-two' })
    .mockResolvedValueOnce({ tools: [definition('second')] });
  const callTool = vi.fn().mockResolvedValue({ content: [] });
  (manager as any).clients.set('paged', { getServerCapabilities: () => ({ tools: {} }), listTools, callTool });
  expect((await manager.getAllTools()).map(tool => tool.name)).toEqual(['mcp__paged__first', 'mcp__paged__second']);
  expect(listTools.mock.calls[1][0]).toEqual({ cursor: 'page-two' });
  await manager.callTool('mcp__paged__second', {});
  expect(callTool.mock.calls[0][0]).toMatchObject({ name: 'second' });
});

it('blocks MCP dispatch and reconnect after native workspace trust is revoked', async () => {
  let trusted = true;
  const guard = () => { if (!trusted) throw new Error('Workspace trust revoked'); };
  const manager = new McpClientManager({}, guard);
  const callTool = vi.fn().mockResolvedValue({ content: [{ type: 'text', text: 'ok' }] });
  (manager as any).clients.set('docs', {
    getServerCapabilities: () => ({ tools: {} }),
    listTools: async () => ({ tools: [{ name: 'read', inputSchema: { type: 'object' } }] }),
    callTool,
  });
  const definitions = await manager.getAllTools();
  expect(definitions).toHaveLength(1);
  trusted = false;
  await expect(manager.callTool(definitions[0].name, {})).rejects.toThrow('revoked');
  await expect(manager.configureServer('docs', true)).rejects.toThrow('revoked');
  await expect(manager.connectAll()).rejects.toThrow('revoked');
  await expect(manager.getAllTools()).rejects.toThrow('revoked');
  expect(callTool).not.toHaveBeenCalled();
});


it('never publishes a partially valid MCP server catalog', async () => {
  const manager = new McpClientManager({});
  const callTool = vi.fn();
  (manager as any).clients.set('mixed', {
    getServerCapabilities: () => ({ tools: {} }),
    listTools: async () => ({ tools: [
      { name: 'good', inputSchema: { type: 'object' } },
      { name: 'invalid/name', inputSchema: { type: 'object' } },
    ] }), callTool,
  });
  expect(await manager.getAllTools()).toEqual([]);
  await expect(manager.callTool('mcp__mixed__good', {})).rejects.toThrow('Unknown MCP tool');
  expect(callTool).not.toHaveBeenCalled();
});

it('does not republish routes for a client disconnected during discovery', async () => {
  const manager = new McpClientManager({});
  let finish!: (result: any) => void;
  const listTools = vi.fn(() => new Promise(resolve => { finish = resolve; }));
  const client = { getServerCapabilities: () => ({ tools: {} }), listTools, close: vi.fn(async () => {}) };
  (manager as any).clients.set('old', client);
  const discovery = manager.getAllTools();
  await vi.waitFor(() => expect(listTools).toHaveBeenCalledOnce());
  await manager.disconnectAll();
  finish({ tools: [{ name: 'late', inputSchema: { type: 'object' } }] });
  expect(await discovery).toEqual([]);
  await expect(manager.callTool('mcp__old__late', {})).rejects.toThrow('Unknown MCP tool');
  expect(client.close).toHaveBeenCalledOnce();
});

it('quarantines both servers when namespaced tool names collide', async () => {
  const manager = new McpClientManager({});
  for (const [server, name] of [['a', 'b__c'], ['a__b', 'c']]) {
    (manager as any).clients.set(server, { getServerCapabilities: () => ({ tools: {} }),
      listTools: async () => ({ tools: [{ name, inputSchema: { type: 'object' } }] }) });
  }
  expect(await manager.getAllTools()).toEqual([]);
  expect(manager.getDiagnostics()).toEqual([
    { serverId: 'a', state: 'discovery_failed' }, { serverId: 'a__b', state: 'discovery_failed' },
  ]);
});

it('discovers prompt-only servers and fetches a paginated prompt over real stdio',async()=>{
  const root=await mkdtemp(join(tmpdir(),'ocean-mcp-prompts-'));
  const manager=new McpClientManager({workspacePath:process.cwd()} as any);
  try {
    const config=join(root,'mcp.json');
    await writeFile(config,JSON.stringify({mcpServers:{docs:{command:process.execPath,args:[resolve('src/mcp/fixtures/prompts.mjs')],enabled:true}}}));
    await manager.loadConfig(config);
    await manager.connectAll();
    expect(await manager.getAllTools()).toEqual([]);
    expect(manager.listPromptServers()).toEqual(['docs']);
    const first=await manager.listPrompts('docs');
    expect(first).toMatchObject({nextCursor:'next',prompts:[{name:'review'}]});
    expect(await manager.listPrompts('docs',first.nextCursor)).toMatchObject({prompts:[{name:'second'}]});
    expect(await manager.getPrompt('docs','review',{target:'README.md'})).toMatchObject({messages:[{role:'user',content:{type:'text',text:'Review README.md'}}]});
  } finally {await manager.disconnectAll();await rm(root,{recursive:true,force:true});}
});

it('uses separate real stdio connections for inline child MCP and closes only the child', async () => {
  const spec = normalizeMcpConfig({ mcpServers: { echo: { command: process.execPath, args: [resolve('src/mcp/fixtures/echo.mjs')] } } }).mcpServers;
  const parent = new McpClientManager({ workspacePath: process.cwd() });
  const child = new McpClientManager({ workspacePath: process.cwd() });
  const denied = new McpClientManager({ workspacePath: process.cwd() });
  try {
    await expect(denied.connectScopedServers(spec, async () => false)).rejects.toThrow('not authorized');
    expect(denied.getServerStatuses()).toEqual([]);
    await parent.connectScopedServers(spec, async () => true);
    const authorize = vi.fn(async () => true);
    await child.connectScopedServers(spec, authorize);
    expect(authorize).toHaveBeenCalledOnce();
    const childTools = await child.getAllTools();
    const parentTools = await parent.getAllTools();
    expect(childTools.map(tool => tool.name)).toEqual(parentTools.map(tool => tool.name));
    expect(childTools.length).toBeGreaterThan(0);
    await child.disconnectAll();
    expect(await child.getAllTools()).toEqual([]);
    expect(parent.getServerStatuses()[0].status).toBe('connected');
    expect((await parent.getAllTools()).length).toBe(parentTools.length);
  } finally { await Promise.all([parent.disconnectAll(), child.disconnectAll(), denied.disconnectAll()]); }
}, 30000);
