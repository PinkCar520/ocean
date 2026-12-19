import { describe, expect, it, vi } from 'vitest';
import {
  McpAppHostSession,
  buildMcpAppCsp,
  buildMcpAppSrcDoc,
  injectCspMeta,
  isMcpAppMessageEvent,
  parseMcpAppDescriptor,
  permissionsToAllowAttribute,
  sanitizeCspDomains,
  type McpAppHostCallbacks,
} from './mcp-app-host';

describe('buildMcpAppCsp', () => {
  it('denies all egress when nothing is declared', () => {
    const csp = buildMcpAppCsp();
    expect(csp).toContain(`default-src 'none'`);
    expect(csp).toContain(`script-src 'unsafe-inline'`);
    expect(csp).toContain(`connect-src 'none'`);
    expect(csp).toContain(`frame-src 'none'`);
    expect(csp).toContain(`base-uri 'none'`);
    expect(csp).toContain(`form-action 'none'`);
  });

  it('maps each declared category to its directive', () => {
    const csp = buildMcpAppCsp({
      connectDomains: ['https://api.example.com'],
      resourceDomains: ['https://cdn.example.com', 'https://*.assets.example.com'],
      frameDomains: ['https://embed.example.com'],
      baseUriDomains: ['https://base.example.com'],
    });
    expect(csp).toContain(`connect-src https://api.example.com`);
    expect(csp).toContain(
      `script-src 'unsafe-inline' https://cdn.example.com https://*.assets.example.com`,
    );
    expect(csp).toContain(`img-src data: https://cdn.example.com`);
    expect(csp).toContain(`style-src 'unsafe-inline' https://cdn.example.com`);
    expect(csp).toContain(`font-src data: https://cdn.example.com`);
    expect(csp).toContain(`frame-src https://embed.example.com`);
    expect(csp).toContain(`base-uri https://base.example.com`);
  });

  it('drops declarations that could smuggle CSP directives', () => {
    expect(
      sanitizeCspDomains([
        'https://ok.example.com',
        `https://evil.example.com; script-src *`,
        `'unsafe-eval'`,
        'data:',
        'https://ok.example.com/path',
        'javascript:alert(1)',
        '*',
      ]),
    ).toEqual(['https://ok.example.com']);
    const csp = buildMcpAppCsp({ connectDomains: [`'unsafe-inline'`] });
    expect(csp).toContain(`connect-src 'none'`);
  });
});

describe('injectCspMeta', () => {
  it('injects as the first head element', () => {
    const html = '<!DOCTYPE html><html><head><title>x</title></head><body></body></html>';
    const out = injectCspMeta(html);
    expect(out.indexOf('Content-Security-Policy')).toBeLessThan(out.indexOf('<title>'));
    expect(out).toContain(`content="default-src 'none';`);
  });

  it('creates a head when the document has none', () => {
    expect(injectCspMeta('<html><body>hi</body></html>')).toContain(
      '<head><meta http-equiv="Content-Security-Policy"',
    );
    expect(buildMcpAppSrcDoc('<p>hi</p>')).toContain('Content-Security-Policy');
  });
});

describe('parseMcpAppDescriptor', () => {
  it('accepts a gateway descriptor and re-parses csp/permissions', () => {
    expect(
      parseMcpAppDescriptor({
        serverId: 'counter',
        resourceUri: 'ui://counter',
        csp: { connectDomains: ['https://api.example.com'], bogus: ['x'] },
        permissions: { camera: {}, clipboardWrite: {}, evil: {} },
      }),
    ).toEqual({
      serverId: 'counter',
      resourceUri: 'ui://counter',
      csp: { connectDomains: ['https://api.example.com'] },
      permissions: { camera: {}, clipboardWrite: {} },
    });
  });

  it('rejects non-ui resources and missing fields', () => {
    expect(parseMcpAppDescriptor(null)).toBeNull();
    expect(parseMcpAppDescriptor({ serverId: 's', resourceUri: 'https://x' })).toBeNull();
    expect(parseMcpAppDescriptor({ resourceUri: 'ui://x' })).toBeNull();
  });
});

describe('permissionsToAllowAttribute', () => {
  it('maps declared permissions to iframe features', () => {
    expect(permissionsToAllowAttribute({ camera: {}, clipboardWrite: {} })).toBe(
      'camera; clipboard-write',
    );
    expect(permissionsToAllowAttribute()).toBeUndefined();
    expect(permissionsToAllowAttribute({})).toBeUndefined();
  });
});

describe('isMcpAppMessageEvent', () => {
  it('requires the exact iframe window and the opaque origin', () => {
    const win = {};
    expect(isMcpAppMessageEvent({ source: win, origin: 'null' }, win)).toBe(true);
    expect(isMcpAppMessageEvent({ source: win, origin: 'https://ocean.example' }, win)).toBe(false);
    expect(isMcpAppMessageEvent({ source: {}, origin: 'null' }, win)).toBe(false);
    expect(isMcpAppMessageEvent({ source: win, origin: 'null' }, null)).toBe(false);
  });
});

function makeSession(callbackOverrides: Partial<McpAppHostCallbacks> = {}) {
  const sent: Array<Record<string, unknown>> = [];
  const callbacks: McpAppHostCallbacks = {
    onToolCall: vi.fn(async () => ({ content: [{ type: 'text', text: 'ok' }] })),
    ...callbackOverrides,
  };
  const session = new McpAppHostSession({
    serverId: 'counter',
    callbacks,
    send: (message) => sent.push(message),
  });
  return { session, sent, callbacks };
}

async function initialize(session: McpAppHostSession) {
  await session.handleMessage({
    jsonrpc: '2.0',
    id: 1,
    method: 'ui/initialize',
    params: { protocolVersion: '2026-01-26', appInfo: { name: 'counter', version: '1' } },
  });
  await session.handleMessage({ jsonrpc: '2.0', method: 'ui/notifications/initialized' });
}

describe('McpAppHostSession handshake', () => {
  it('answers ui/initialize with host info and capabilities', async () => {
    const { session, sent } = makeSession();
    await session.handleMessage({
      jsonrpc: '2.0',
      id: 7,
      method: 'ui/initialize',
      params: { protocolVersion: '2026-01-26' },
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      jsonrpc: '2.0',
      id: 7,
      result: {
        protocolVersion: '2026-01-26',
        hostInfo: { name: 'Ocean' },
        hostContext: { displayMode: 'inline' },
      },
    });
    expect(session.isInitialized).toBe(false);
  });

  it('rejects view requests before the handshake completes', async () => {
    const { session, sent, callbacks } = makeSession();
    await session.handleMessage({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'increment', arguments: {} },
    });
    expect(callbacks.onToolCall).not.toHaveBeenCalled();
    expect(sent[0]).toMatchObject({ id: 2, error: { code: -32002 } });
  });
});

describe('McpAppHostSession approval isolation', () => {
  it('never sends tool-input while input is unapproved (null)', async () => {
    const { session, sent } = makeSession();
    session.setApprovedToolInput(null);
    await initialize(session);
    session.setApprovedToolInput(undefined);
    expect(sent.filter((m) => m.method === 'ui/notifications/tool-input')).toEqual([]);
  });

  it('buffers approved tool-input and tool-result until initialized, in order', async () => {
    const { session, sent } = makeSession();
    const input = { start: 41 };
    const result = { content: [{ type: 'text', text: '41' }] };
    session.setApprovedToolInput(input);
    session.setToolResult(result);
    expect(sent).toEqual([]);

    await initialize(session);
    const notifications = sent.filter((m) => typeof m.method === 'string');
    expect(notifications).toEqual([
      { jsonrpc: '2.0', method: 'ui/notifications/tool-input', params: { arguments: input } },
      { jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: result },
    ]);
  });

  it('sends approved input immediately once initialized, once per value', async () => {
    const { session, sent } = makeSession();
    await initialize(session);
    sent.length = 0;
    const input = { start: 1 };
    session.setApprovedToolInput(input);
    session.setApprovedToolInput(input);
    expect(sent).toEqual([
      { jsonrpc: '2.0', method: 'ui/notifications/tool-input', params: { arguments: input } },
    ]);
  });

  it('forwards tool-cancelled after the handshake', async () => {
    const { session, sent } = makeSession();
    session.notifyToolCancelled('user denied');
    await initialize(session);
    expect(sent).toContainEqual({
      jsonrpc: '2.0',
      method: 'ui/notifications/tool-cancelled',
      params: { reason: 'user denied' },
    });
  });
});

describe('McpAppHostSession JSON-RPC dispatch', () => {
  it('routes tools/call to onToolCall with the bound serverId', async () => {
    const { session, sent, callbacks } = makeSession();
    await initialize(session);
    sent.length = 0;
    await session.handleMessage({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'increment', arguments: { by: 2 } },
    });
    expect(callbacks.onToolCall).toHaveBeenCalledWith('counter', 'increment', { by: 2 });
    expect(sent[0]).toMatchObject({
      id: 3,
      result: { content: [{ type: 'text', text: 'ok' }] },
    });
  });

  it('routes ui/message and ui/update-model-context', async () => {
    const onMessage = vi.fn();
    const onContextUpdate = vi.fn();
    const { session, sent } = makeSession({ onMessage, onContextUpdate });
    await initialize(session);
    sent.length = 0;
    await session.handleMessage({
      jsonrpc: '2.0',
      id: 4,
      method: 'ui/message',
      params: { role: 'user', content: [{ type: 'text', text: 'hi' }] },
    });
    await session.handleMessage({
      jsonrpc: '2.0',
      id: 5,
      method: 'ui/update-model-context',
      params: { structuredContent: { count: 3 } },
    });
    expect(onMessage).toHaveBeenCalledWith([{ type: 'text', text: 'hi' }]);
    expect(onContextUpdate).toHaveBeenCalledWith({ structuredContent: { count: 3 } });
    expect(sent).toEqual([
      { jsonrpc: '2.0', id: 4, result: {} },
      { jsonrpc: '2.0', id: 5, result: {} },
    ]);
  });

  it('validates ui/open-link URLs and grants only inline by default', async () => {
    const onOpenLink = vi.fn();
    const { session, sent } = makeSession({ onOpenLink });
    await initialize(session);
    sent.length = 0;
    await session.handleMessage({
      jsonrpc: '2.0',
      id: 6,
      method: 'ui/open-link',
      params: { url: 'javascript:alert(1)' },
    });
    await session.handleMessage({
      jsonrpc: '2.0',
      id: 7,
      method: 'ui/open-link',
      params: { url: 'https://example.com' },
    });
    await session.handleMessage({
      jsonrpc: '2.0',
      id: 8,
      method: 'ui/request-display-mode',
      params: { mode: 'fullscreen' },
    });
    expect(onOpenLink).toHaveBeenCalledTimes(1);
    expect(onOpenLink).toHaveBeenCalledWith('https://example.com');
    expect(sent[0]).toMatchObject({ id: 6, error: { code: -32602 } });
    expect(sent[1]).toMatchObject({ id: 7, result: {} });
    expect(sent[2]).toMatchObject({ id: 8, result: { mode: 'inline' } });
  });

  it('answers unknown methods with a JSON-RPC error', async () => {
    const { session, sent } = makeSession();
    await initialize(session);
    sent.length = 0;
    await session.handleMessage({ jsonrpc: '2.0', id: 9, method: 'ui/explode', params: {} });
    expect(sent[0]).toMatchObject({ id: 9, error: { code: -32601 } });
  });

  it('surfaces callback failures as JSON-RPC errors, not crashes', async () => {
    const { session, sent } = makeSession({
      onToolCall: vi.fn(async () => {
        throw new Error('tool not visible to apps');
      }),
    });
    await initialize(session);
    sent.length = 0;
    await session.handleMessage({
      jsonrpc: '2.0',
      id: 10,
      method: 'tools/call',
      params: { name: 'secret', arguments: {} },
    });
    expect(sent[0]).toMatchObject({
      id: 10,
      error: { message: 'tool not visible to apps' },
    });
  });

  it('ignores garbage, responses and unknown notifications', async () => {
    const { session, sent } = makeSession();
    await initialize(session);
    sent.length = 0;
    await session.handleMessage('not json-rpc');
    await session.handleMessage({ jsonrpc: '2.0', id: 1, result: {} });
    await session.handleMessage({ jsonrpc: '2.0', method: 'ui/notifications/whatever' });
    expect(sent).toEqual([]);
  });
});
