import { api } from './api-client';
import {
  parseMcpAppCsp,
  parseMcpAppPermissions,
  type McpAppCsp,
  type McpAppPermissions,
} from './mcp-app-host';

/**
 * Default Gateway wiring for MCP Apps. `McpAppHost` uses these when the
 * caller does not inject its own fetch/tool-call callbacks; both
 * endpoints are authenticated (not Public) on the Gateway.
 */

export interface McpAppResource {
  uri: string;
  mimeType: string;
  text: string;
  csp?: McpAppCsp;
  permissions?: McpAppPermissions;
}

interface GatewayEnvelope<T> {
  success: boolean;
  data: T;
}

/** GET /api/mcp/apps/resource?serverId&uri — ui:// HTML, mimeType checked server-side. */
export async function fetchMcpAppResource(
  serverId: string,
  uri: string,
): Promise<McpAppResource> {
  const query = new URLSearchParams({ serverId, uri });
  const envelope = await api.get<GatewayEnvelope<McpAppResource>>(
    `/api/mcp/apps/resource?${query.toString()}`,
  );
  const data = envelope.data;
  if (!data || typeof data.text !== 'string') {
    throw new Error('MCP App resource response is missing HTML text');
  }
  return {
    uri: data.uri,
    mimeType: data.mimeType,
    text: data.text,
    csp: parseMcpAppCsp(data.csp),
    permissions: parseMcpAppPermissions(data.permissions),
  };
}

/**
 * POST /api/mcp/apps/tool-call — the Gateway enforces that the tool
 * belongs to `serverId` and is visible to apps (`_meta.ui.visibility`).
 */
export async function callMcpAppTool(
  serverId: string,
  toolName: string,
  args: Record<string, unknown>,
): Promise<unknown> {
  const envelope = await api.post<GatewayEnvelope<unknown>>('/api/mcp/apps/tool-call', {
    serverId,
    name: toolName,
    arguments: args,
  });
  return envelope.data;
}
