import React, { useEffect, useMemo, useRef, useState } from 'react';
import { cn } from '../lib/utils';
import {
  McpAppHostSession,
  buildMcpAppSrcDoc,
  isMcpAppMessageEvent,
  permissionsToAllowAttribute,
  type McpAppCsp,
  type McpAppPermissions,
} from '../lib/mcp-app-host';
import { callMcpAppTool, fetchMcpAppResource } from '../lib/mcp-app-api';

export interface McpAppHostProps {
  /** MCP server that owns the app; tool calls are bound to it. */
  serverId: string;
  /** Display name for the source label; falls back to serverId. */
  serverName?: string;
  /** `ui://` resource URI from the tool's `_meta.ui.resourceUri`. */
  resourceUri: string;
  /**
   * App HTML. When omitted the component fetches it from the Gateway
   * (`GET /api/mcp/apps/resource`); pass it explicitly for local
   * sessions or tests.
   */
  html?: string;
  /** Declared `_meta.ui.csp` (tool descriptor wins over resource meta). */
  csp?: McpAppCsp;
  /** Declared `_meta.ui.permissions`. */
  permissions?: McpAppPermissions;
  /**
   * Tool arguments AFTER user approval. Null/undefined = not approved:
   * nothing is sent to the view, so pending approval data never leaks
   * into third-party UI.
   */
  approvedToolInput?: unknown | null;
  /** Tool result forwarded as `ui/notifications/tool-result` after handshake. */
  toolResult?: unknown;
  /** Set (reason string or true) when the tool call was cancelled/denied. */
  toolCancelled?: string | boolean;
  /**
   * View -> host `tools/call`. Defaults to the Gateway app tool-call
   * endpoint, which enforces server binding and app visibility.
   */
  onToolCall?: (
    serverId: string,
    toolName: string,
    args: Record<string, unknown>,
  ) => Promise<unknown>;
  /** View -> host `ui/message` content. */
  onMessage?: (content: unknown) => void | Promise<void>;
  /** View -> host `ui/update-model-context` params. */
  onContextUpdate?: (content: unknown) => void | Promise<void>;
  /** View -> host `ui/open-link`; defaults to a noopener new tab. */
  onOpenLink?: (url: string) => void | Promise<void>;
  /** View -> host `ui/request-display-mode`; return the granted mode. */
  onRequestDisplayMode?: (mode: string) => string | Promise<string>;
  className?: string;
  /** Fixed iframe height; otherwise follows size-changed notifications. */
  height?: number | string;
}

const DEFAULT_HEIGHT = 320;
const MIN_HEIGHT = 120;
const MAX_HEIGHT = 1200;

/**
 * Host shell for an MCP App (SEP-1865) view.
 *
 * The view is third-party HTML, so it renders in an iframe with
 * `sandbox="allow-scripts"` and deliberately WITHOUT
 * `allow-same-origin`: it runs in an opaque origin, cannot touch host
 * DOM/storage/cookies, and can only talk back through the JSON-RPC
 * channels in `lib/mcp-app-host`. This is stricter than the spec's
 * different-origin requirement (no separate app origin to provision,
 * and no origin to spoof); the tradeoff is that origin-bound browser
 * APIs (localStorage, some permission prompts) are unavailable to
 * apps. A CSP built from the declared `_meta.ui.csp` is injected into
 * the document; undeclared network access is denied.
 */
export function McpAppHost(props: McpAppHostProps) {
  const {
    serverId,
    serverName,
    resourceUri,
    html: htmlProp,
    csp: cspProp,
    permissions: permissionsProp,
    approvedToolInput,
    toolResult,
    toolCancelled,
    className,
    height: heightProp,
  } = props;

  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const sessionRef = useRef<McpAppHostSession | null>(null);
  // Latest callbacks/props for the session, which outlives renders.
  const propsRef = useRef(props);
  propsRef.current = props;

  const [fetched, setFetched] = useState<{
    html: string;
    csp?: McpAppCsp;
    permissions?: McpAppPermissions;
  } | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [autoHeight, setAutoHeight] = useState(DEFAULT_HEIGHT);

  useEffect(() => {
    if (htmlProp !== undefined) return;
    let cancelled = false;
    setFetched(null);
    setLoadError(null);
    fetchMcpAppResource(serverId, resourceUri)
      .then((resource) => {
        if (!cancelled) {
          setFetched({ html: resource.text, csp: resource.csp, permissions: resource.permissions });
        }
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setLoadError(error instanceof Error ? error.message : '加载 MCP App 失败');
        }
      });
    return () => {
      cancelled = true;
    };
  }, [htmlProp, serverId, resourceUri]);

  const html = htmlProp ?? fetched?.html;
  const csp = cspProp ?? fetched?.csp;
  const permissions = permissionsProp ?? fetched?.permissions;
  const srcDoc = useMemo(
    () => (html === undefined ? undefined : buildMcpAppSrcDoc(html, csp)),
    [html, csp],
  );

  // One JSON-RPC session per rendered document. Recreating the iframe
  // document (new html/resource) starts a fresh handshake.
  useEffect(() => {
    if (srcDoc === undefined) return;
    const session = new McpAppHostSession({
      serverId,
      callbacks: {
        onToolCall: (sid, toolName, args) =>
          propsRef.current.onToolCall
            ? propsRef.current.onToolCall(sid, toolName, args)
            : callMcpAppTool(sid, toolName, args),
        onMessage: (content) => propsRef.current.onMessage?.(content),
        onContextUpdate: (content) => propsRef.current.onContextUpdate?.(content),
        onOpenLink: (url) => {
          if (propsRef.current.onOpenLink) return propsRef.current.onOpenLink(url);
          window.open(url, '_blank', 'noopener,noreferrer');
        },
        onRequestDisplayMode: (mode) =>
          propsRef.current.onRequestDisplayMode
            ? propsRef.current.onRequestDisplayMode(mode)
            : 'inline',
        onSizeChanged: ({ height }) => {
          if (typeof height === 'number' && Number.isFinite(height)) {
            setAutoHeight(Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, Math.round(height))));
          }
        },
      },
      send: (message) => {
        // Opaque-origin recipient: targetOrigin must be '*'. Safety
        // comes from addressing this exact contentWindow and from the
        // inbound source/origin check below.
        iframeRef.current?.contentWindow?.postMessage(message, '*');
      },
    });
    sessionRef.current = session;
    // Re-apply current host state to the fresh session; the session
    // buffers until the view completes the handshake, and unapproved
    // input (null) is never forwarded.
    session.setApprovedToolInput(propsRef.current.approvedToolInput ?? null);
    if (propsRef.current.toolResult !== undefined) {
      session.setToolResult(propsRef.current.toolResult);
    }
    if (propsRef.current.toolCancelled) {
      session.notifyToolCancelled(
        typeof propsRef.current.toolCancelled === 'string'
          ? propsRef.current.toolCancelled
          : undefined,
      );
    }

    const onWindowMessage = (event: MessageEvent) => {
      if (!isMcpAppMessageEvent(event, iframeRef.current?.contentWindow)) return;
      void session.handleMessage(event.data);
    };
    window.addEventListener('message', onWindowMessage);
    return () => {
      window.removeEventListener('message', onWindowMessage);
      if (sessionRef.current === session) sessionRef.current = null;
    };
  }, [srcDoc, serverId]);

  useEffect(() => {
    sessionRef.current?.setApprovedToolInput(approvedToolInput ?? null);
  }, [approvedToolInput]);

  useEffect(() => {
    if (toolResult !== undefined) sessionRef.current?.setToolResult(toolResult);
  }, [toolResult]);

  useEffect(() => {
    if (toolCancelled) {
      sessionRef.current?.notifyToolCancelled(
        typeof toolCancelled === 'string' ? toolCancelled : undefined,
      );
    }
  }, [toolCancelled]);

  return (
    <div className={cn('w-full overflow-hidden rounded-md border', className)}>
      <div className="flex items-center gap-2 border-b bg-muted/40 px-3 py-1.5 text-xs text-muted-foreground">
        <span className="font-medium text-foreground">{serverName ?? serverId}</span>
        <span className="rounded bg-muted px-1.5 py-0.5 font-medium">Custom</span>
        <span className="truncate font-mono">{resourceUri}</span>
      </div>
      {loadError ? (
        <p role="alert" className="px-3 py-4 text-sm text-destructive">
          {loadError}
        </p>
      ) : srcDoc === undefined ? (
        <p className="px-3 py-4 text-sm text-muted-foreground">加载 MCP App…</p>
      ) : (
        <iframe
          ref={iframeRef}
          title={`${serverName ?? serverId} MCP App`}
          srcDoc={srcDoc}
          sandbox="allow-scripts"
          allow={permissionsToAllowAttribute(permissions)}
          referrerPolicy="no-referrer"
          className="block w-full border-0 bg-background"
          style={{ height: heightProp ?? autoHeight }}
        />
      )}
    </div>
  );
}
