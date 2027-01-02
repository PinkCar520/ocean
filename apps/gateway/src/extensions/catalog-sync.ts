import {
  extensionEntitySchema,
  type ExtensionEntity,
} from '@ocean/contracts';
import { faviconFor } from './extension-catalog';

/**
 * Community catalog pipeline. Official presets are the first layer;
 * this module syncs the second layer from the public protocol
 * registry to fill the catalog to its target size. Screening:
 * remote HTTPS endpoints only, latest active version, namespace
 * ownership verified by the registry at publish time, deduped by
 * service and endpoint, category quotas, and an endpoint probe
 * before listing. Community entries never carry the verified
 * badge; health and last probe time stay visible.
 */

/** Directory size floor, not a cap: official entries and probed-alive
 * community entries are all kept; the catalog grows with syncs. */
export const CATALOG_FLOOR = 500;
export const CATALOG_TARGET = CATALOG_FLOOR;

export const CATEGORY_QUOTAS: Record<string, number> = {
  code: 90,
  work: 90,
  data: 70,
  'sales-marketing': 60,
  finance: 50,
  communication: 50,
  life: 50,
  design: 40,
};

export interface RegistryRemote {
  type: string;
  url: string;
  headers?: Array<{ name: string; isRequired?: boolean; isSecret?: boolean }>;
}

export interface RegistryServer {
  name: string;
  title?: string;
  description?: string;
  version: string;
  websiteUrl?: string;
  repository?: { url?: string };
  icons?: Array<{ src: string }>;
  remotes?: RegistryRemote[];
}

export interface RegistryEntry {
  server: RegistryServer;
  _meta?: {
    'io.modelcontextprotocol.registry/official'?: {
      status?: string;
      isLatest?: boolean;
      publishedAt?: string;
      updatedAt?: string;
    };
  };
}

export interface CatalogCandidate {
  /** Registry name, e.g. io.github.owner/server. */
  registryName: string;
  title: string;
  description: string;
  version: string;
  endpoint: string;
  transport: 'streamable-http' | 'sse';
  homepage?: string;
  icon?: string;
  category: string;
  updatedAt: string;
  requiresHeaders: boolean;
  requiredHeader?: string;
}

const CATEGORY_KEYWORDS: Array<[string, string[]]> = [
  ['finance', ['finance', 'bank', 'payment', 'invoice', 'accounting', 'tax', 'crypto', 'trading', 'stock', 'billing', 'payroll', 'expense']],
  ['sales-marketing', ['crm', 'sales', 'marketing', 'seo', 'ads', 'advertising', 'email campaign', 'lead', 'hubspot', 'salesforce', 'analytics marketing']],
  ['design', ['design', 'figma', 'image', 'video', 'photo', 'ui/', 'ux', 'illustration', '3d', 'animation']],
  ['communication', ['chat', 'message', 'messaging', 'slack', 'discord', 'telegram', 'whatsapp', 'sms', 'notification', 'meeting', 'calendar', 'email', 'mail']],
  ['data', ['database', 'sql', 'postgres', 'mysql', 'mongodb', 'redis', 'data', 'analytics', 'search', 'vector', 'etl', 'warehouse', 'spreadsheet', 'csv']],
  ['code', ['code', 'git', 'github', 'gitlab', 'developer', 'api', 'deploy', 'ci/', 'docker', 'kubernetes', 'testing', 'debug', 'programming', 'sdk', 'documentation', 'docs']],
  ['life', ['weather', 'travel', 'flight', 'hotel', 'food', 'recipe', 'health', 'fitness', 'music', 'news', 'map', 'location', 'shopping', 'home', 'sport']],
  ['work', ['project', 'task', 'document', 'note', 'wiki', 'office', 'productivity', 'workflow', 'ticket', 'support', 'hr', 'recruit']],
];

function httpsOnly(url?: string): string | undefined {
  return url && url.startsWith('https://') ? url : undefined;
}

export function normalizeEndpoint(endpoint: string): string {
  return endpoint.replace(/\/+$/, '').toLowerCase();
}

export function classifyCategory(text: string): string {
  const haystack = text.toLowerCase();
  let best = 'work';
  let bestScore = 0;
  for (const [category, keywords] of CATEGORY_KEYWORDS) {
    const score = keywords.reduce(
      (sum, keyword) => sum + (haystack.includes(keyword) ? 1 : 0), 0,
    );
    if (score > bestScore) {
      best = category;
      bestScore = score;
    }
  }
  return best;
}

/** Screen one registry entry; null means screened out, with reason. */
export function screenEntry(
  entry: RegistryEntry,
): { candidate: CatalogCandidate } | { rejected: string } {
  const meta = entry._meta?.['io.modelcontextprotocol.registry/official'];
  if (meta?.status && meta.status !== 'active') {
    return { rejected: `status:${meta.status}` };
  }
  if (meta && meta.isLatest === false) return { rejected: 'not-latest' };
  const server = entry.server;
  const remotes = (server.remotes ?? []).filter(
    (remote) => remote.type === 'streamable-http' || remote.type === 'sse',
  );
  if (remotes.length === 0) return { rejected: 'no-remote-endpoint' };
  const remote = remotes.find((r) => r.type === 'streamable-http') ?? remotes[0];
  let url: URL;
  try {
    url = new URL(remote.url);
  } catch {
    return { rejected: 'invalid-endpoint' };
  }
  if (url.protocol !== 'https:') return { rejected: 'non-https-endpoint' };
  if (url.username || url.password) return { rejected: 'endpoint-credentials' };
  if (/[{}]/.test(remote.url)) return { rejected: 'templated-endpoint' };
  const requiredHeaders = (remote.headers ?? []).filter((h) => h.isRequired);
  if (requiredHeaders.length > 1) {
    return { rejected: 'multiple-required-headers' };
  }
  const title = (server.title ?? server.name.split('/').pop() ?? server.name)
    .trim().slice(0, 120);
  const description = (server.description ?? title).trim().slice(0, 500);
  if (!title || !description) return { rejected: 'missing-metadata' };
  return {
    candidate: {
      registryName: server.name,
      title,
      description,
      version: server.version,
      endpoint: remote.url,
      transport: remote.type as CatalogCandidate['transport'],
      homepage: httpsOnly(server.websiteUrl ?? server.repository?.url),
      icon: httpsOnly(server.icons?.[0]?.src),
      category: classifyCategory(`${server.name} ${title} ${description}`),
      updatedAt: meta?.updatedAt ?? meta?.publishedAt
        ?? new Date(0).toISOString(),
      requiresHeaders: requiredHeaders.length > 0,
      requiredHeader: requiredHeaders[0]?.name,
    },
  };
}

export interface ScreenReport {
  candidates: CatalogCandidate[];
  rejected: Record<string, number>;
  duplicates: number;
}

export function screenEntries(
  entries: RegistryEntry[],
  excludeEndpoints: Set<string>,
  excludeNames: Set<string>,
): ScreenReport {
  const rejected: Record<string, number> = {};
  const byName = new Map<string, CatalogCandidate>();
  const byEndpoint = new Map<string, CatalogCandidate>();
  let duplicates = 0;
  for (const entry of entries) {
    const result = screenEntry(entry);
    if ('rejected' in result) {
      rejected[result.rejected] = (rejected[result.rejected] ?? 0) + 1;
      continue;
    }
    const candidate = result.candidate;
    if (excludeEndpoints.has(normalizeEndpoint(candidate.endpoint))
      || excludeNames.has(candidate.registryName.toLowerCase())) {
      rejected['official-duplicate'] = (rejected['official-duplicate'] ?? 0) + 1;
      continue;
    }
    const existing = byName.get(candidate.registryName)
      ?? byEndpoint.get(normalizeEndpoint(candidate.endpoint));
    if (existing) {
      duplicates += 1;
      if (candidate.updatedAt > existing.updatedAt) {
        // Replace fully: drop the loser's name and endpoint keys
        // so no stale alias resurrects it as a second entry.
        byName.delete(existing.registryName);
        byEndpoint.delete(normalizeEndpoint(existing.endpoint));
        byName.set(candidate.registryName, candidate);
        byEndpoint.set(normalizeEndpoint(candidate.endpoint), candidate);
      }
      continue;
    }
    byName.set(candidate.registryName, candidate);
    byEndpoint.set(normalizeEndpoint(candidate.endpoint), candidate);
  }
  return { candidates: [...byName.values()], rejected, duplicates };
}

/**
 * Order entries so category minimums are met first, then keep
 * every remaining candidate: the floor is a minimum guarantee,
 * never a cap that truncates alive entries.
 */
export function selectByQuota(
  candidates: CatalogCandidate[],
  officialByCategory: Record<string, number>,
  target = CATALOG_TARGET,
  quotaMultiplier = 1,
): { selected: CatalogCandidate[]; byCategory: Record<string, number> } {
  const officialTotal = Object.values(officialByCategory)
    .reduce((sum, n) => sum + n, 0);
  const need = Math.max(target - officialTotal, candidates.length);
  const sorted = [...candidates].sort(
    (a, b) => b.updatedAt.localeCompare(a.updatedAt),
  );
  const selected: CatalogCandidate[] = [];
  const taken = new Set<string>();
  const byCategory: Record<string, number> = { ...officialByCategory };
  for (const [category, quota] of Object.entries(CATEGORY_QUOTAS)) {
    let remaining = quota * quotaMultiplier
      - (officialByCategory[category] ?? 0);
    for (const candidate of sorted) {
      if (remaining <= 0 || selected.length >= need) break;
      if (candidate.category !== category || taken.has(candidate.registryName)) {
        continue;
      }
      taken.add(candidate.registryName);
      selected.push(candidate);
      byCategory[category] = (byCategory[category] ?? 0) + 1;
      remaining -= 1;
    }
  }
  for (const candidate of sorted) {
    if (selected.length >= need) break;
    if (taken.has(candidate.registryName)) continue;
    taken.add(candidate.registryName);
    selected.push(candidate);
    byCategory[candidate.category] = (byCategory[candidate.category] ?? 0) + 1;
  }
  return { selected, byCategory };
}

export function catalogKey(registryName: string): string {
  const slug = registryName.toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[^a-z0-9]+/, '');
  if (slug.length <= 110) return `catalog.${slug}`;
  let hash = 0;
  for (const ch of registryName) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return `catalog.${slug.slice(0, 100)}-${hash.toString(36)}`;
}

export function candidateEntity(
  candidate: CatalogCandidate,
  health: 'online' | 'degraded' | 'offline' | 'unknown',
  lastCheckedAt: string,
): ExtensionEntity {
  const publisher = candidate.registryName.split('/')[0] ?? 'community';
  return extensionEntitySchema.parse({
    key: catalogKey(candidate.registryName),
    name: { 'zh-CN': candidate.title, en: candidate.title },
    summary: {
      'zh-CN': candidate.description.slice(0, 300),
      en: candidate.description.slice(0, 300),
    },
    icon: candidate.icon ?? faviconFor(candidate.homepage ?? candidate.endpoint),
    publisher,
    verified: false,
    catalogTier: 'community',
    health,
    lastCheckedAt,
    homepage: candidate.homepage,
    keywords: [candidate.category],
    purpose: {
      'zh-CN': candidate.description.slice(0, 1000),
      en: candidate.description.slice(0, 1000),
    },
    description: {
      'zh-CN': candidate.description.slice(0, 1000),
      en: candidate.description.slice(0, 1000),
    },
    examples: [],
    version: candidate.version.slice(0, 80),
    category: candidate.category,
    permissions: {
      dataScopes: ['tools'],
      read: ['tools'], write: ['tools'], actions: ['tools'],
      networkDomains: [new URL(candidate.endpoint).hostname],
    },
    forms: {
      protocol: {
        transport: candidate.transport,
        endpoint: candidate.endpoint,
        endpoints: [],
        tools: [],
        approval: { allowedTools: [], approvalTools: [], deniedTools: [] },
      },
      connection: {
        accountLabel: {
          'zh-CN': `${candidate.title} 账号`,
          en: `${candidate.title} account`,
        },
        authMethods: ['oauth-discovery', 'token'],
        tokenPlacement: candidate.requiredHeader
          && candidate.requiredHeader.toLowerCase() !== 'authorization'
          ? { kind: 'header' as const, name: candidate.requiredHeader }
          : undefined,
        scopes: [],
        accessTiers: ['read', 'write', 'action'],
      },
      distribution: {
        source: 'catalog',
        packageRef: candidate.registryName,
        components: ['protocol', 'connection'],
      },
    },
    updatedAt: candidate.updatedAt,
  });
}

/**
 * Probe one endpoint with a protocol initialize handshake.
 * A JSON-RPC result, or an auth challenge (401/403), means the
 * service is alive; anything else is offline for listing.
 */
export async function probeEndpoint(
  endpoint: string,
  fetchFn: typeof fetch = fetch,
  timeoutMs = 8000,
  transport: 'streamable-http' | 'sse' = 'streamable-http',
): Promise<'online' | 'degraded' | 'offline'> {
  try {
    if (transport === 'sse') {
      const response = await fetchFn(endpoint, {
        method: 'GET',
        headers: { accept: 'text/event-stream' },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (response.status === 401 || response.status === 403) return 'online';
      if (!response.ok) return 'offline';
      const contentType = response.headers.get('content-type') ?? '';
      await response.body?.cancel().catch(() => undefined);
      return contentType.includes('text/event-stream') ? 'online' : 'degraded';
    }
    const response = await fetchFn(endpoint, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'ocean-catalog-probe', version: '1.0.0' },
        },
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (response.status === 401 || response.status === 403) return 'online';
    if (!response.ok) return 'offline';
    const text = await response.text();
    if (text.includes('"result"') || text.includes('protocolVersion')) {
      return 'online';
    }
    return 'degraded';
  } catch {
    return 'offline';
  }
}

export async function probeAll(
  candidates: CatalogCandidate[],
  concurrency = 24,
  fetchFn: typeof fetch = fetch,
): Promise<Map<string, 'online' | 'degraded' | 'offline'>> {
  const results = new Map<string, 'online' | 'degraded' | 'offline'>();
  let index = 0;
  const workers = Array.from(
    { length: Math.min(concurrency, candidates.length) },
    async () => {
      while (index < candidates.length) {
        const candidate = candidates[index];
        index += 1;
        results.set(
          candidate.registryName,
          await probeEndpoint(
            candidate.endpoint, fetchFn, 8000, candidate.transport,
          ),
        );
      }
    },
  );
  await Promise.all(workers);
  return results;
}

/**
 * Category search terms for registry discovery. The registry is
 * far too large to page through whole; searching per quota
 * category yields a relevant candidate pool in bounded requests.
 */
export const CATEGORY_SEARCHES: Record<string, string[]> = {
  // Registry search matches server names only, so terms stay
  // single tokens that appear in names.
  code: ['github', 'dev', 'deploy'],
  work: ['project', 'docs', 'task'],
  data: ['database', 'analytics', 'data'],
  'sales-marketing': ['crm', 'marketing', 'sales'],
  finance: ['finance', 'payment', 'billing'],
  communication: ['chat', 'email', 'meeting'],
  life: ['weather', 'travel', 'shopping'],
  design: ['design', 'image', 'video', 'figma'],
};

async function fetchSearchPages(
  fetchFn: typeof fetch,
  baseUrl: string,
  search: string,
  maxPages: number,
): Promise<RegistryEntry[]> {
  const entries: RegistryEntry[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < maxPages; page += 1) {
    const url = new URL(`${baseUrl}/v0/servers`);
    url.searchParams.set('limit', '100');
    url.searchParams.set('version', 'latest');
    url.searchParams.set('search', search);
    if (cursor) url.searchParams.set('cursor', cursor);
    const response = await fetchFn(url.toString(), {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) {
      throw new Error(`Registry fetch failed: HTTP ${response.status}`);
    }
    const body = await response.json() as {
      servers?: RegistryEntry[];
      metadata?: { nextCursor?: string };
    };
    entries.push(...(body.servers ?? []));
    cursor = body.metadata?.nextCursor;
    if (!cursor || (body.servers ?? []).length === 0) break;
  }
  return entries;
}

export async function fetchRegistryEntries(
  fetchFn: typeof fetch = fetch,
  baseUrl = 'https://registry.modelcontextprotocol.io',
  pagesPerSearch = 3,
): Promise<RegistryEntry[]> {
  const searches = Object.values(CATEGORY_SEARCHES).flat();
  const entries: RegistryEntry[] = [];
  let index = 0;
  const workers = Array.from(
    { length: Math.min(8, searches.length) },
    async () => {
      while (index < searches.length) {
        const search = searches[index];
        index += 1;
        entries.push(
          ...await fetchSearchPages(fetchFn, baseUrl, search, pagesPerSearch),
        );
      }
    },
  );
  await Promise.all(workers);
  return entries;
}
