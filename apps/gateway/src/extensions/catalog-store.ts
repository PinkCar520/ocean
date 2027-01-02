import {
  extensionEntitySchema,
  type ExtensionEntity,
} from '@ocean/contracts';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PRESET_EXTENSIONS, faviconFor } from './extension-catalog';
import {
  candidateEntity, fetchRegistryEntries, normalizeEndpoint, probeAll,
  screenEntries, selectByQuota, CATALOG_TARGET,
} from './catalog-sync';

/**
 * Community catalog storage. A generated snapshot ships with the
 * deployment so the catalog is complete out of the box; an
 * administrator-triggered sync refreshes entries into the
 * database, which then overrides the snapshot. Probe failures
 * delist entries instead of silently keeping dead endpoints.
 */

interface SnapshotShape {
  generatedAt: string;
  officialCount: number;
  communityCount: number;
  byCategory: Record<string, number>;
  entries: unknown[];
}

function loadSnapshot(): SnapshotShape {
  const candidates = [
    join(__dirname, 'catalog-snapshot.json'),
    join(process.cwd(), 'src/extensions/catalog-snapshot.json'),
    join(process.cwd(), 'apps/gateway/src/extensions/catalog-snapshot.json'),
  ];
  for (const path of candidates) {
    if (existsSync(path)) {
      return JSON.parse(readFileSync(path, 'utf8')) as SnapshotShape;
    }
  }
  return {
    generatedAt: new Date(0).toISOString(),
    officialCount: 0,
    communityCount: 0,
    byCategory: {},
    entries: [],
  };
}

const snapshotData = loadSnapshot();

let snapshotCache: ExtensionEntity[] | undefined;
export function snapshotCatalog(): ExtensionEntity[] {
  if (!snapshotCache) {
    const entries: ExtensionEntity[] = [];
    for (const raw of snapshotData.entries) {
      const parsed = extensionEntitySchema.safeParse(raw);
      if (parsed.success) {
        const entry = parsed.data;
        entries.push(entry.icon ? entry : {
          ...entry,
          icon: faviconFor(
            entry.homepage ?? entry.forms.protocol?.endpoint,
          ),
        });
      }
    }
    snapshotCache = entries;
  }
  return snapshotCache;
}

export function snapshotMeta() {
  return {
    generatedAt: snapshotData.generatedAt,
    officialCount: snapshotData.officialCount,
    communityCount: snapshotData.communityCount,
    byCategory: snapshotData.byCategory,
  };
}

let dbCache: { at: number; entries: ExtensionEntity[] } | undefined;
export async function loadCatalogEntities(
  prisma: any,
): Promise<ExtensionEntity[]> {
  if (dbCache && Date.now() - dbCache.at < 60_000) return dbCache.entries;
  const table = prisma?.extensionCatalogEntry;
  if (table?.findMany) {
    try {
      // Delisted rows stay visible as offline/needs_attention so an
      // authorized entry never silently disappears.
      const rows = await table.findMany({});
      if (rows.length > 0) {
        const entries: ExtensionEntity[] = [];
        for (const row of rows) {
          const parsed = extensionEntitySchema.safeParse(row.entity);
          if (parsed.success) {
            entries.push({
              ...parsed.data,
              icon: parsed.data.icon ?? faviconFor(
                parsed.data.homepage
                  ?? parsed.data.forms.protocol?.endpoint,
              ),
              health: row.delisted ? 'offline' : row.health,
              lastCheckedAt: row.lastCheckedAt
                ? new Date(row.lastCheckedAt).toISOString()
                : parsed.data.lastCheckedAt,
            });
          }
        }
        if (entries.length > 0) {
          dbCache = { at: Date.now(), entries };
          return entries;
        }
      }
    } catch {
      // Snapshot remains the fallback; sync failure is reported
      // by the sync action itself, not hidden here.
    }
  }
  return snapshotCatalog();
}

export async function catalogEntityByKey(
  prisma: any,
  key: string,
): Promise<ExtensionEntity | undefined> {
  const entries = await loadCatalogEntities(prisma);
  return entries.find((entry) => entry.key === key);
}

export interface CatalogSyncReport {
  registryEntries: number;
  screenedCandidates: number;
  screenedOut: Record<string, number>;
  duplicates: number;
  probed: number;
  probeFailed: number;
  officialCount: number;
  communityCount: number;
  total: number;
  byCategory: Record<string, number>;
  syncedAt: string;
}

/**
 * Full incremental sync: fetch, screen, probe, quota-select,
 * upsert survivors and delist entries that no longer qualify or
 * fail probing. Throws on registry failure so the caller reports
 * it instead of pretending the catalog is fresh.
 */
export async function syncCatalog(
  prisma: any,
  fetchFn: typeof fetch = fetch,
): Promise<CatalogSyncReport> {
  const officialByCategory: Record<string, number> = {};
  const excludeEndpoints = new Set<string>();
  for (const preset of PRESET_EXTENSIONS) {
    const category = preset.category ?? 'work';
    officialByCategory[category] = (officialByCategory[category] ?? 0) + 1;
    const endpoint = preset.forms.protocol?.endpoint;
    if (endpoint) excludeEndpoints.add(normalizeEndpoint(endpoint));
    for (const extra of preset.forms.protocol?.endpoints ?? []) {
      excludeEndpoints.add(normalizeEndpoint(extra.url));
    }
  }
  const officialCount = PRESET_EXTENSIONS.length;
  const need = Math.max(0, CATALOG_TARGET - officialCount);

  const entries = await fetchRegistryEntries(fetchFn);
  const excludeNames = new Set<string>();
  for (const entry of entries) {
    const name = entry.server.name.toLowerCase();
    const leaf = name.split('/').pop() ?? '';
    if (PRESET_EXTENSIONS.some((preset) => {
      const slug = preset.key.replace('official.', '');
      return leaf === slug || leaf.startsWith(`${slug}-`)
        || leaf.endsWith(`-${slug}`);
    })) excludeNames.add(name);
  }
  const screened = screenEntries(entries, excludeEndpoints, excludeNames);
  const pool = selectByQuota(
    screened.candidates, officialByCategory, officialCount + need * 3, 3,
  ).selected;
  const health = await probeAll(pool, 32, fetchFn);
  const alive = pool.filter(
    (candidate) => health.get(candidate.registryName) !== 'offline',
  );
  const { selected, byCategory } = selectByQuota(
    alive, officialByCategory, CATALOG_TARGET,
  );
  const syncedAt = new Date();
  const entities = selected.map((candidate) => candidateEntity(
    candidate,
    health.get(candidate.registryName) ?? 'unknown',
    syncedAt.toISOString(),
  ));

  const table = prisma?.extensionCatalogEntry;
  if (table?.upsert) {
    const keepKeys = new Set(entities.map((entity) => entity.key));
    for (const entity of entities) {
      const data = {
        key: entity.key,
        registryName: entity.forms.distribution?.packageRef ?? entity.key,
        category: entity.category ?? 'work',
        entity: entity as unknown as object,
        health: entity.health ?? 'unknown',
        lastCheckedAt: syncedAt,
        delisted: false,
      };
      await table.upsert({
        where: { key: entity.key },
        create: data,
        update: data,
      });
    }
    const existing = await table.findMany({
      where: { delisted: false },
      select: { key: true },
    });
    for (const row of existing) {
      if (!keepKeys.has(row.key)) {
        await table.update({
          where: { key: row.key },
          data: { delisted: true, health: 'offline', lastCheckedAt: syncedAt },
        });
      }
    }
  }

  return {
    registryEntries: entries.length,
    screenedCandidates: screened.candidates.length,
    screenedOut: screened.rejected,
    duplicates: screened.duplicates,
    probed: pool.length,
    probeFailed: pool.length - alive.length,
    officialCount,
    communityCount: entities.length,
    total: officialCount + entities.length,
    byCategory,
    syncedAt: syncedAt.toISOString(),
  };
}
