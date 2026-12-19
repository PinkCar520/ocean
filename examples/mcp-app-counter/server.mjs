#!/usr/bin/env node
/**
 * Minimal MCP App example (SEP-1865): a counter view.
 *
 * - `show_counter` is a normal model-visible tool that declares an app
 *   view via `_meta.ui.resourceUri: "ui://counter"`. When the model
 *   calls it, Ocean mounts the view in a sandboxed iframe and forwards
 *   the (approved) arguments + result to it.
 * - `increment` declares `_meta.ui.visibility: ["app"]`, so it is
 *   hidden from the model and callable only from the view through the
 *   host's `tools/call` channel.
 * - `ui://counter` serves the self-contained HTML view with mimeType
 *   `text/html;profile=mcp-app`. No CSP domains are declared, so the
 *   host denies the view all network egress; it talks to the host
 *   exclusively over postMessage JSON-RPC.
 *
 * Run:  npm install && node server.mjs   (stdio transport)
 * Then register it in the Gateway mcp.config.json, e.g.
 *   { "id": "counter", "name": "Counter", "command": "node",
 *     "args": ["<abs path>/examples/mcp-app-counter/server.mjs"],
 *     "enabled": true }
 */
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';

const APP_URI = 'ui://counter';
const APP_MIME_TYPE = 'text/html;profile=mcp-app';

let count = 0;

const counterHtml = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Counter</title>
<style>
  body { font-family: system-ui, sans-serif; margin: 16px; color: #111; }
  #count { font-size: 40px; font-weight: 600; }
  button { font-size: 16px; padding: 6px 16px; cursor: pointer; }
  #status { color: #666; font-size: 13px; margin-top: 8px; }
</style>
</head>
<body>
<div id="count">…</div>
<button id="increment" disabled>+1</button>
<div id="status">connecting…</div>
<script>
  let nextId = 1;
  const pending = new Map();
  const status = document.getElementById('status');
  const countEl = document.getElementById('count');
  const button = document.getElementById('increment');

  function send(message) { window.parent.postMessage(message, '*'); }
  function request(method, params) {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      send({ jsonrpc: '2.0', id, method, params });
    });
  }
  function notify(method, params) { send({ jsonrpc: '2.0', method, params }); }

  function showCount(value) {
    if (typeof value === 'number') countEl.textContent = String(value);
  }

  window.addEventListener('message', (event) => {
    const message = event.data;
    if (!message || message.jsonrpc !== '2.0') return;
    if (message.id !== undefined && pending.has(message.id)) {
      const { resolve, reject } = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) reject(new Error(message.error.message));
      else resolve(message.result);
      return;
    }
    if (message.method === 'ui/notifications/tool-input') {
      // Approved arguments of the show_counter call that mounted us.
      status.textContent = 'tool-input: ' + JSON.stringify(message.params?.arguments ?? {});
    }
    if (message.method === 'ui/notifications/tool-result') {
      showCount(message.params?.structuredContent?.count);
      button.disabled = false;
      status.textContent = 'ready';
    }
    if (message.method === 'ui/notifications/tool-cancelled') {
      status.textContent = 'tool call cancelled';
      button.disabled = true;
    }
  });

  button.addEventListener('click', async () => {
    button.disabled = true;
    try {
      // App-only tool: not visible to the model, callable from here.
      const result = await request('tools/call', {
        name: 'increment',
        arguments: { by: 1 },
      });
      const value = result?.structuredContent?.count;
      showCount(value);
      // Tell the host what the model should know next turn.
      await request('ui/update-model-context', {
        content: [{ type: 'text', text: 'Counter is now ' + value }],
        structuredContent: { count: value },
      });
      status.textContent = 'incremented via tools/call';
    } catch (error) {
      status.textContent = 'error: ' + error.message;
    } finally {
      button.disabled = false;
    }
  });

  (async () => {
    await request('ui/initialize', {
      protocolVersion: '2026-01-26',
      appInfo: { name: 'counter', version: '1.0.0' },
      appCapabilities: {},
    });
    notify('ui/notifications/initialized');
  })().catch((error) => { status.textContent = 'initialize failed: ' + error.message; });
</script>
</body>
</html>`;

const server = new Server(
  { name: 'mcp-app-counter', version: '1.0.0' },
  { capabilities: { tools: {}, resources: {} } },
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: 'show_counter',
      description: 'Show the counter app, optionally starting from a value.',
      inputSchema: {
        type: 'object',
        properties: { start: { type: 'number' } },
      },
      _meta: {
        ui: {
          resourceUri: APP_URI,
          // No csp domains declared: the host denies all egress.
        },
      },
    },
    {
      name: 'increment',
      description: 'Increment the counter (app-only; hidden from the model).',
      inputSchema: {
        type: 'object',
        properties: { by: { type: 'number' } },
      },
      _meta: {
        ui: { visibility: ['app'] },
      },
    },
  ],
}));

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args = {} } = request.params;
  if (name === 'show_counter') {
    if (typeof args.start === 'number') count = args.start;
    return {
      content: [{ type: 'text', text: `Counter is ${count}` }],
      structuredContent: { count },
    };
  }
  if (name === 'increment') {
    count += typeof args.by === 'number' ? args.by : 1;
    return {
      content: [{ type: 'text', text: `Counter is ${count}` }],
      structuredContent: { count },
    };
  }
  throw new Error(`Unknown tool: ${name}`);
});

server.setRequestHandler(ListResourcesRequestSchema, async () => ({
  resources: [
    {
      uri: APP_URI,
      name: 'Counter view',
      description: 'MCP App HTML view for show_counter',
      mimeType: APP_MIME_TYPE,
    },
  ],
}));

server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
  if (request.params.uri !== APP_URI) {
    throw new Error(`Unknown resource: ${request.params.uri}`);
  }
  return {
    contents: [
      {
        uri: APP_URI,
        mimeType: APP_MIME_TYPE,
        text: counterHtml,
        _meta: { ui: { csp: {} } },
      },
    ],
  };
});

await server.connect(new StdioServerTransport());
