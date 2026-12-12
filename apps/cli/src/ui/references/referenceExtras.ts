import Fuse from 'fuse.js';
import type { SearchResult } from '../../utils/fileIndex/index.js';
/**
 * Agent and MCP resource sources adapted from restored-src/src/hooks/unifiedSuggestions.ts
 * and restored-src/src/utils/attachments.ts. All resource I/O uses the caller's
 * authorized tool adapter. Mentions never authorize agent execution or resource reads.
 */
export type ReferenceExtra = { path: string; description: string; kind: 'agent' | 'mcp_resource'; name?: string; server?: string; agentType?: string };
export type ReferenceAgent = { name: string; description: string };
const safeDescription = (value: string) => value.replace(/[\x00-\x1f\x7f-\x9f]/g, ' ').slice(0, 240);
type ResourceReader = (name: 'mcp_list_resources' | 'mcp_read_resource', input: Record<string, unknown>) => Promise<any>;
type ResourceMetadata = { uri: string; name?: string; description?: string };

export function agentReferenceSuggestions(agents: readonly ReferenceAgent[]): ReferenceExtra[] {
  return agents.map(agent => ({ path: agent.name + ' (agent)', description: safeDescription(agent.description), agentType: agent.name, kind: 'agent' }));
}

const MAX_UNIFIED_SUGGESTIONS=15;
const safeExtras=(extras:readonly ReferenceExtra[])=>extras.filter(item=>! /[\x00-\x1f\x7f-\x9f"]/.test(item.path));
function scoredExtras(extras:readonly ReferenceExtra[],query:string) {
  const data=safeExtras(extras).map(extra=>({...extra,displayText:extra.path}));
  if(!query)return data.map(item=>({item,score:0}));
  const fuse=new Fuse(data,{includeScore:true,threshold:0.6,keys:[
    {name:'displayText',weight:2},{name:'name',weight:3},{name:'server',weight:1},
    {name:'description',weight:1},{name:'agentType',weight:3},
  ]});
  return fuse.search(query,{limit:MAX_UNIFIED_SUGGESTIONS}).map(result=>({item:result.item,score:result.score??0.5}));
}

export function rankExtraReferences(extras: readonly ReferenceExtra[], query: string): ReferenceExtra[] {
  return scoredExtras(extras,query).slice(0,MAX_UNIFIED_SUGGESTIONS).map(result=>result.item);
}

export type UnifiedReference = {path:string;description:string;kind:'file'|'agent'|'mcp_resource'};
/** Reference unifiedSuggestions.ts: score files using Nucleo and remote/agent
 * metadata using Fuse, then merge by score. Exclude ambiguous duplicate
 * paths rather than showing a file that resolves to an extra reference. */
export function unifiedReferenceSuggestions(files:readonly SearchResult[],extras:readonly ReferenceExtra[],query:string):UnifiedReference[] {
  const available=safeExtras(extras);
  const extraPaths=new Set(available.map(item=>item.path));
  const counts=new Map<string,number>();
  for(const item of available)counts.set(item.path,(counts.get(item.path)??0)+1);
  const rankedFiles=files.filter(file=>!extraPaths.has(file.path)).map(file=>({
    item:{path:file.path,description:file.path.endsWith('/')?'Directory':'File',kind:'file' as const},score:file.score
  }));
  const rankedExtras=scoredExtras(available.filter(item=>counts.get(item.path)===1),query);
  return [...rankedFiles,...rankedExtras].sort((a,b)=>a.score-b.score).slice(0,MAX_UNIFIED_SUGGESTIONS).map(result=>result.item);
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
        server: entry.value.server, name: resource.name || resource.uri,
        kind: 'mcp_resource' as const,
      })) : []);
}

/** Reference messages.ts mcp_resource: preserve text, describe binary
 * content instead of inserting raw base64, and make empty results explicit.
 * Never turn server-controlled metadata into system instructions. */
export function projectMcpResourceContents(value:unknown):Record<string,unknown>[] {
  if(!value||typeof value!=='object'||!('contents' in value)||!Array.isArray(value.contents))
    throw Error('Invalid or truncated MCP resource result');
  const projected:Record<string,unknown>[]=[];
  if(value.contents.length>512)throw Error('MCP resource contains too many content items');
  for(const item of value.contents){
    if(!item||typeof item!=='object')continue;
    const mimeType=typeof item.mimeType==='string'?safeDescription(item.mimeType):'application/octet-stream';
    const uri=typeof item.uri==='string'?item.uri.slice(0,4096):undefined;
    if(typeof item.text==='string')projected.push({kind:'text',uri,mimeType,text:item.text});
    else if(typeof item.blob==='string')projected.push({kind:'binary',uri,mimeType,text:'[Binary content: '+mimeType+']'});
  }
  if(!projected.length)projected.push({kind:'empty',text:value.contents.length?'(No displayable content)':'(No content)'});
  return projected;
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
  return {path, kind:'mcp_resource', server, uri, name:resource.name || uri, description:resource.description,
    content:{contents:projectMcpResourceContents(content)}};
}
