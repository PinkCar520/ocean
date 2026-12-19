/**
 * MCP Apps (SEP-1865) host-side pure logic.
 *
 * An MCP App is a third-party HTML view declared by an MCP tool via
 * `_meta.ui.resourceUri` (a `ui://` resource, mimeType
 * `text/html;profile=mcp-app`). The host renders it in a sandboxed
 * iframe and speaks JSON-RPC 2.0 over postMessage:
 *
 *   View -> Host  ui/initialize, ui/notifications/initialized,
 *                 tools/call, ui/message, ui/update-model-context,
 *                 ui/open-link, ui/request-display-mode, ping
 *   Host -> View  ui/notifications/tool-input (approved input only),
 *                 ui/notifications/tool-result,
 *                 ui/notifications/tool-cancelled
 *
 * Security model (stricter than the spec's different-origin iframe):
 * the component uses `sandbox="allow-scripts"` WITHOUT
 * `allow-same-origin`, so the view runs in an opaque origin
 * (`event.origin === 'null'`), cannot read host DOM/storage/cookies,
 * and can only reach the host through the JSON-RPC channels below.
 * A CSP <meta> built from the server's declared `_meta.ui.csp` is
 * injected into the HTML head; anything not declared gets no network.
 * Approval isolation: tool input is only forwarded after the host
 * marks it approved (`setApprovedToolInput(non-null)`); pending,
 * unapproved arguments never reach the view.
 *
 * This module is framework-free so it can be unit-tested directly;
 * `components/McpAppHost.tsx` is the thin React shell around it.
 */

export const MCP_APP_MIME_TYPE = 'text/html;profile=mcp-app';
export const MCP_APP_PROTOCOL_VERSION = '2026-01-26';
export const MCP_APP_EXTENSION_ID = 'io.modelcontextprotocol/ui';

/** `_meta.ui.csp` declaration from the MCP server. Omitted = no egress. */
export interface McpAppCsp {
  connectDomains?: string[];
  resourceDomains?: string[];
  frameDomains?: string[];
  baseUriDomains?: string[];
}

/** `_meta.ui.permissions` declaration; presence of a key = requested. */
export interface McpAppPermissions {
  camera?: Record<string, unknown>;
  microphone?: Record<string, unknown>;
  geolocation?: Record<string, unknown>;
  clipboardWrite?: Record<string, unknown>;
}

/** Descriptor the Gateway attaches to a tool result as `mcpApp`. */
export interface McpAppDescriptor {
  serverId: string;
  resourceUri: string;
  csp?: McpAppCsp;
  permissions?: McpAppPermissions;
}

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

export function parseMcpAppCsp(value: unknown): McpAppCsp | undefined {
  const record = asRecord(value);
  if (!record) return undefined;
  const csp: McpAppCsp = {};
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
): McpAppPermissions | undefined {
  const record = asRecord(value);
  if (!record) return undefined;
  const permissions: McpAppPermissions = {};
  for (const key of ['camera', 'microphone', 'geolocation', 'clipboardWrite'] as const) {
    if (asRecord(record[key])) permissions[key] = {};
  }
  return Object.keys(permissions).length ? permissions : undefined;
}

/**
 * Validate an untrusted `mcpApp` value from a tool result. Returns null
 * unless it names a server and a `ui://` resource; csp/permissions are
 * re-parsed field by field so stray keys never reach the iframe.
 */
export function parseMcpAppDescriptor(value: unknown): McpAppDescriptor | null {
  const record = asRecord(value);
  if (!record) return null;
  const { serverId, resourceUri } = record;
  if (typeof serverId !== 'string' || !serverId) return null;
  if (typeof resourceUri !== 'string' || !resourceUri.startsWith('ui://')) return null;
  const descriptor: McpAppDescriptor = { serverId, resourceUri };
  const csp = parseMcpAppCsp(record.csp);
  const permissions = parseMcpAppPermissions(record.permissions);
  if (csp) descriptor.csp = csp;
  if (permissions) descriptor.permissions = permissions;
  return descriptor;
}

// ──────────────────────────────────────────────
// CSP construction
// ──────────────────────────────────────────────

/**
 * A declared domain is only accepted as a bare origin
 * (`https://host`, `https://*.host`, optional port). Anything else —
 * paths, quotes, semicolons, CSP keywords like `'unsafe-inline'`,
 * schemes like `data:` — is dropped, so a malicious declaration cannot
 * smuggle extra CSP directives into the injected policy.
 */
const CSP_DOMAIN_PATTERN =
  /^https?:\/\/(\*\.)?[a-z0-9-]+(\.[a-z0-9-]+)*(:\d{1,5})?$/i;

export function sanitizeCspDomains(domains?: string[]): string[] {
  if (!domains) return [];
  const seen = new Set<string>();
  for (const domain of domains) {
    const trimmed = domain.trim().toLowerCase();
    if (CSP_DOMAIN_PATTERN.test(trimmed)) seen.add(trimmed);
  }
  return [...seen];
}

function sourceList(domains: string[] | undefined, fallback: string): string {
  const clean = sanitizeCspDomains(domains);
  return clean.length ? clean.join(' ') : fallback;
}

/**
 * Build the CSP for an MCP App view from its declared `_meta.ui.csp`.
 * Undeclared categories get no network access:
 * - script/style: inline allowed (the view is a self-contained HTML
 *   document) plus declared resource domains for external assets.
 * - img/font: `data:` (no egress; inline assets) plus resource domains.
 * - connect/frame/base-uri: declared domains only, else `'none'`.
 */
export function buildMcpAppCsp(csp?: McpAppCsp): string {
  const resource = sanitizeCspDomains(csp?.resourceDomains);
  const resourceSuffix = resource.length ? ` ${resource.join(' ')}` : '';
  return [
    `default-src 'none'`,
    `script-src 'unsafe-inline'${resourceSuffix}`,
    `style-src 'unsafe-inline'${resourceSuffix}`,
    `img-src data:${resourceSuffix}`,
    `font-src data:${resourceSuffix}`,
    `media-src data:${resourceSuffix}`,
    `connect-src ${sourceList(csp?.connectDomains, `'none'`)}`,
    `frame-src ${sourceList(csp?.frameDomains, `'none'`)}`,
    `base-uri ${sourceList(csp?.baseUriDomains, `'none'`)}`,
    `form-action 'none'`,
    `worker-src 'none'`,
  ].join('; ');
}

/**
 * Inject the CSP as the first element of <head> so it applies before
 * any resource in the document can load. If the app ships its own CSP
 * meta, both apply (intersection), so ours can only tighten it.
 */
export function injectCspMeta(html: string, csp?: McpAppCsp): string {
  const meta = `<meta http-equiv="Content-Security-Policy" content="${buildMcpAppCsp(csp)}">`;
  const headMatch = html.match(/<head[^>]*>/i);
  if (headMatch?.index !== undefined) {
    const at = headMatch.index + headMatch[0].length;
    return html.slice(0, at) + meta + html.slice(at);
  }
  const htmlMatch = html.match(/<html[^>]*>/i);
  if (htmlMatch?.index !== undefined) {
    const at = htmlMatch.index + htmlMatch[0].length;
    return `${html.slice(0, at)}<head>${meta}</head>${html.slice(at)}`;
  }
  return `<!DOCTYPE html><head>${meta}</head>${html}`;
}

/** Full srcDoc document for the sandboxed iframe. */
export function buildMcpAppSrcDoc(html: string, csp?: McpAppCsp): string {
  return injectCspMeta(html, csp);
}

/** Map declared permissions to an iframe `allow` attribute value. */
export function permissionsToAllowAttribute(
  permissions?: McpAppPermissions,
): string | undefined {
  if (!permissions) return undefined;
  const features: string[] = [];
  if (permissions.camera) features.push('camera');
  if (permissions.microphone) features.push('microphone');
  if (permissions.geolocation) features.push('geolocation');
  if (permissions.clipboardWrite) features.push('clipboard-write');
  return features.length ? features.join('; ') : undefined;
}

/**
 * Inbound postMessage gate: only the exact iframe window, and only
 * from the opaque origin produced by `sandbox` without
 * `allow-same-origin`. A view that somehow obtained a real origin
 * (or any other window) is rejected.
 */
export function isMcpAppMessageEvent(
  event: { source: unknown; origin: string },
  iframeWindow: unknown,
): boolean {
  return iframeWindow != null && event.source === iframeWindow && event.origin === 'null';
}

// ──────────────────────────────────────────────
// JSON-RPC session
// ──────────────────────────────────────────────

export interface McpAppHostCallbacks {
  /**
   * View -> host `tools/call`. The host (Gateway) must enforce that
   * the tool belongs to `serverId` and is app-visible; the view only
   * supplies a tool name and arguments.
   */
  onToolCall: (
    serverId: string,
    toolName: string,
    args: Record<string, unknown>,
  ) => Promise<unknown>;
  /** View -> host `ui/message`: content the app asks to add as a user message. */
  onMessage?: (content: unknown) => void | Promise<void>;
  /** View -> host `ui/update-model-context`: context for the next model turn. */
  onContextUpdate?: (content: unknown) => void | Promise<void>;
  /** View -> host `ui/open-link` (http/https only; validated here). */
  onOpenLink?: (url: string) => void | Promise<void>;
  /**
   * View -> host `ui/request-display-mode`. Return the mode actually
   * granted; without a callback only `inline` is granted.
   */
  onRequestDisplayMode?: (mode: string) => string | Promise<string>;
  /** View -> host `ui/notifications/size-changed`. */
  onSizeChanged?: (size: { width?: number; height?: number }) => void;
  /** Fired once the view completed the initialize handshake. */
  onInitialized?: () => void;
}

export interface McpAppHostSessionOptions {
  serverId: string;
  callbacks: McpAppHostCallbacks;
  /** Transport to the view (iframe contentWindow postMessage). */
  send: (message: Record<string, unknown>) => void;
  hostInfo?: { name: string; version: string };
  theme?: 'light' | 'dark';
}

const JSON_RPC_INVALID_REQUEST = -32600;
const JSON_RPC_METHOD_NOT_FOUND = -32601;
const JSON_RPC_INVALID_PARAMS = -32602;
const JSON_RPC_INTERNAL_ERROR = -32603;
const JSON_RPC_NOT_INITIALIZED = -32002;

/**
 * One host<->view session. Buffers host->view notifications until the
 * view finishes `ui/initialize` + `ui/notifications/initialized`, and
 * never forwards tool input that has not been marked approved.
 */
export class McpAppHostSession {
  private readonly serverId: string;
  private readonly callbacks: McpAppHostCallbacks;
  private readonly send: (message: Record<string, unknown>) => void;
  private readonly hostInfo: { name: string; version: string };
  private readonly theme?: 'light' | 'dark';

  private initializeSeen = false;
  private initialized = false;
  private approvedToolInput: { value: unknown } | null = null;
  private toolInputSentFor: unknown = undefined;
  private pendingToolResult: { value: unknown } | null = null;
  private toolResultSentFor: unknown = undefined;
  private pendingCancellation: { reason?: string } | null = null;

  constructor(options: McpAppHostSessionOptions) {
    this.serverId = options.serverId;
    this.callbacks = options.callbacks;
    this.send = options.send;
    this.hostInfo = options.hostInfo ?? { name: 'Ocean', version: '1.0.0' };
    this.theme = options.theme;
  }

  get isInitialized(): boolean {
    return this.initialized;
  }

  /**
   * Mark the tool arguments as approved and forward them to the view
   * (after the handshake). Passing null/undefined means "not approved"
   * and guarantees nothing is sent — pending approval data must never
   * reach third-party UI.
   */
  setApprovedToolInput(input: unknown): void {
    if (input === null || input === undefined) {
      this.approvedToolInput = null;
      return;
    }
    this.approvedToolInput = { value: input };
    this.flushToolInput();
  }

  /** Forward the tool result to the view (after the handshake). */
  setToolResult(result: unknown): void {
    if (result === undefined) return;
    this.pendingToolResult = { value: result };
    this.flushToolResult();
  }

  /** Notify the view that the tool call was cancelled. */
  notifyToolCancelled(reason?: string): void {
    if (!this.initialized) {
      this.pendingCancellation = { reason };
      return;
    }
    this.sendNotification('ui/notifications/tool-cancelled', { reason });
  }

  private flushToolInput(): void {
    if (!this.initialized || !this.approvedToolInput) return;
    if (this.toolInputSentFor === this.approvedToolInput.value) return;
    this.toolInputSentFor = this.approvedToolInput.value;
    this.sendNotification('ui/notifications/tool-input', {
      arguments: this.approvedToolInput.value,
    });
  }

  private flushToolResult(): void {
    if (!this.initialized || !this.pendingToolResult) return;
    if (this.toolResultSentFor === this.pendingToolResult.value) return;
    this.toolResultSentFor = this.pendingToolResult.value;
    this.sendNotification('ui/notifications/tool-result', this.pendingToolResult.value);
  }

  private flushPending(): void {
    this.flushToolInput();
    this.flushToolResult();
    if (this.pendingCancellation) {
      const { reason } = this.pendingCancellation;
      this.pendingCancellation = null;
      this.sendNotification('ui/notifications/tool-cancelled', { reason });
    }
  }

  private sendNotification(method: string, params: unknown): void {
    this.send({ jsonrpc: '2.0', method, params });
  }

  private sendResult(id: string | number, result: unknown): void {
    this.send({ jsonrpc: '2.0', id, result });
  }

  private sendError(id: string | number | null, code: number, message: string): void {
    this.send({ jsonrpc: '2.0', id, error: { code, message } });
  }

  /** Handle one raw postMessage payload from the view. */
  async handleMessage(data: unknown): Promise<void> {
    const message = asRecord(data);
    if (!message || message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
      // Responses to host requests and garbage are ignored; a malformed
      // request that still carries an id gets an Invalid Request error.
      const id = message?.id;
      if (typeof id === 'string' || typeof id === 'number') {
        if (typeof message?.method === 'string') {
          this.sendError(id, JSON_RPC_INVALID_REQUEST, 'Invalid JSON-RPC request');
        }
      }
      return;
    }

    const method = message.method;
    const params = asRecord(message.params) ?? {};
    const id = message.id;
    const isRequest = typeof id === 'string' || typeof id === 'number';

    if (!isRequest) {
      this.handleNotification(method, params);
      return;
    }

    try {
      const result = await this.handleRequest(method, params);
      this.sendResult(id, result);
    } catch (error) {
      const rpcError = error as { code?: unknown; message?: unknown };
      const code = typeof rpcError?.code === 'number' ? rpcError.code : JSON_RPC_INTERNAL_ERROR;
      const text = typeof rpcError?.message === 'string' ? rpcError.message : 'Host error';
      this.sendError(id, code, text);
    }
  }

  private handleNotification(method: string, params: Record<string, unknown>): void {
    switch (method) {
      case 'ui/notifications/initialized': {
        if (!this.initializeSeen || this.initialized) return;
        this.initialized = true;
        this.flushPending();
        this.callbacks.onInitialized?.();
        return;
      }
      case 'ui/notifications/size-changed': {
        if (!this.initialized) return;
        this.callbacks.onSizeChanged?.({
          width: typeof params.width === 'number' ? params.width : undefined,
          height: typeof params.height === 'number' ? params.height : undefined,
        });
        return;
      }
      default:
        // notifications/cancelled, request-teardown, unknown
        // notifications: no response is defined; ignore.
        return;
    }
  }

  private async handleRequest(
    method: string,
    params: Record<string, unknown>,
  ): Promise<unknown> {
    if (method === 'ui/initialize') {
      this.initializeSeen = true;
      const requested = params.protocolVersion;
      return {
        protocolVersion:
          typeof requested === 'string' && requested
            ? requested
            : MCP_APP_PROTOCOL_VERSION,
        hostInfo: this.hostInfo,
        hostCapabilities: {
          openLinks: {},
          serverTools: {},
          serverResources: {},
          updateModelContext: { text: {}, structuredContent: {} },
          message: { text: {}, structuredContent: {} },
        },
        hostContext: {
          ...(this.theme ? { theme: this.theme } : {}),
          displayMode: 'inline',
          availableDisplayModes: ['inline'],
        },
      };
    }

    if (method === 'ping') return {};

    if (!this.initialized) {
      throw {
        code: JSON_RPC_NOT_INITIALIZED,
        message: 'MCP App view is not initialized',
      };
    }

    switch (method) {
      case 'tools/call': {
        const name = params.name;
        if (typeof name !== 'string' || !name) {
          throw { code: JSON_RPC_INVALID_PARAMS, message: 'tools/call requires a tool name' };
        }
        const args = asRecord(params.arguments) ?? {};
        return this.callbacks.onToolCall(this.serverId, name, args);
      }
      case 'ui/message': {
        await this.callbacks.onMessage?.(params.content ?? params);
        return {};
      }
      case 'ui/update-model-context': {
        await this.callbacks.onContextUpdate?.(params);
        return {};
      }
      case 'ui/open-link': {
        const url = params.url;
        if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) {
          throw { code: JSON_RPC_INVALID_PARAMS, message: 'ui/open-link requires an http(s) URL' };
        }
        if (!this.callbacks.onOpenLink) {
          throw { code: JSON_RPC_METHOD_NOT_FOUND, message: 'ui/open-link is not supported by this host' };
        }
        await this.callbacks.onOpenLink(url);
        return {};
      }
      case 'ui/request-display-mode': {
        const mode = typeof params.mode === 'string' ? params.mode : 'inline';
        const granted = this.callbacks.onRequestDisplayMode
          ? await this.callbacks.onRequestDisplayMode(mode)
          : 'inline';
        return { mode: granted };
      }
      default:
        throw { code: JSON_RPC_METHOD_NOT_FOUND, message: `Method not found: ${method}` };
    }
  }
}

