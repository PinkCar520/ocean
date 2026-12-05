/**
 * Agent and MCP resource sources adapted from restored-src/src/hooks/unifiedSuggestions.ts
 * and restored-src/src/utils/attachments.ts. All resource I/O uses the caller's
 * authorized tool adapter. Mentions never authorize agent execution or resource reads.
 */
export type ReferenceExtra = { path: string; description: string; kind: 'agent' | 'mcp_resource' };
export type ReferenceAgent = { name: string; description: string };
const safeDescription = (value: string) => value.replace(/[\x00-\x1f\x7f-\x9f]/g, ' ').slice(0, 240);
type ResourceReader = (name: 'mcp_list_resources' | 'mcp_read_resource', input: Record<string, unknown>) => Promise<any>;
type ResourceMetadata = { uri: string; name?: string; description?: string };

export function agentReferenceSuggestions(agents: readonly ReferenceAgent[]): ReferenceExtra[] {
  return agents.map(agent => ({ path: agent.name + ' (agent)', description: safeDescription(agent.description), kind: 'agent' }));
}

export function rankExtraReferences(extras: readonly ReferenceExtra[], query: string): ReferenceExtra[] {
  const lower = query.toLowerCase();
  const score = (item: ReferenceExtra) => {
    const path = item.path.toLowerCase();
    return path === lower ? 0 : path.startsWith(lower) ? 1 : path.includes(lower) ? 2 :
      item.description.toLowerCase().includes(lower) ? 3 : 4;
  };
  return extras.filter(item => !/[\x00-\x1f\x7f-\x9f"]/.test(item.path) && score(item) < 4)
    .sort((a,b) => score(a)-score(b) || a.path.localeCompare(b.path)).slice(0,15);
}

async function listResources(server: string, read: ResourceReader): Promise<ResourceMetadata[]> {
  const result = new Map<string, ResourceMetadata>();
  let cursor: string | undefined;
  const seen = new Set<string>();
  for (let page = 0; page < 4; page++) {
    const value = await read('mcp_list_resources', { server, ...(cursor ? {cursor} : {}) });
    if (!Array.isArray(value?.resources)) throw Error('MCP resource catalog unavailable: ' + server);
    for (const resource of value.resources) {
      if (typeof resource?.uri !== 'string' || !resource.uri || resource.uri.length > 4096) continue;
      result.set(resource.uri, {
        uri: resource.uri,
        ...(typeof resource.name === 'string' ? {name: resource.name} : {}),
        ...(typeof resource.description === 'string' ? {description: resource.description} : {}),
      });
      if (result.size >= 200) return [...result.values()];
    }
    cursor = typeof value.nextCursor === 'string' && value.nextCursor ? value.nextCursor : undefined;
    if (!cursor || seen.has(cursor)) break;
    seen.add(cursor);
  }
  return [...result.values()];
}

export async function mcpReferenceSuggestions(servers: readonly string[], read: ResourceReader): Promise<ReferenceExtra[]> {
  const catalogs = await Promise.allSettled(servers.map(async server => ({server, resources: await listResources(server, read)})));
  return catalogs.flatMap(entry => entry.status === 'fulfilled'
    ? entry.value.resources.map(resource => ({
        path: entry.value.server + ':' + resource.uri,
        description: safeDescription(resource.description || resource.name || resource.uri),
        kind: 'mcp_resource' as const,
      })) : []);
}

export async function resolveExtraReference(path: string, agents: () => readonly ReferenceAgent[],
  servers: readonly string[], read: ResourceReader): Promise<Record<string, unknown> | undefined> {
  const explicitAgent = /^([\w:.@-]+) \(agent\)$/.exec(path);
  const legacyAgent = /^agent-([\w:.@-]+)$/.exec(path);
  if (explicitAgent || legacyAgent) {
    const name = (explicitAgent ?? legacyAgent)![1];
    const agent = agents().find(item => item.name === name);
    if (agent) return {path, kind:'agent', agentType:agent.name};
    if (explicitAgent) throw Error('Unknown agent reference: ' + name);
  }
  const colon = path.indexOf(':');
  if (colon <= 0) return;
  const server = path.slice(0, colon), uri = path.slice(colon + 1);
  if (!servers.includes(server)) return;
  if (!uri) throw Error('Missing MCP resource URI: ' + server);
  const resource = (await listResources(server, read)).find(item => item.uri === uri);
  if (!resource) throw Error('MCP resource not found in authorized catalog: ' + path);
  const content = await read('mcp_read_resource', {server, uri});
  if (!Array.isArray(content?.contents)) throw Error('Invalid MCP resource result: ' + path);
  return {path, kind:'mcp_resource', server, uri, name:resource.name || uri, content};
}
