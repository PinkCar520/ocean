/**
 * Regenerate the community catalog snapshot from the public
 * protocol registry. Official presets are the first layer and
 * count toward the target; community entries fill the rest by
 * category quota after screening and endpoint probing.
 *
 * Usage: node sync-catalog (bundled) [--out path] [--pool N]
 */
import { writeFileSync } from 'node:fs';
import { PRESET_EXTENSIONS } from '../src/extensions/extension-catalog';
import {
  candidateEntity, fetchRegistryEntries, normalizeEndpoint, probeAll,
  screenEntries, selectByQuota, CATALOG_TARGET,
} from '../src/extensions/catalog-sync';

async function main() {
  const outIndex = process.argv.indexOf('--out');
  const out = outIndex >= 0
    ? process.argv[outIndex + 1]
    : 'src/extensions/catalog-snapshot.json';
  const poolIndex = process.argv.indexOf('--pool');
  const poolFactor = poolIndex >= 0 ? Number(process.argv[poolIndex + 1]) : 3;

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
  const officialTotal = PRESET_EXTENSIONS.length;
  const need = Math.max(0, CATALOG_TARGET - officialTotal);

  console.log('fetching registry…');
  const entries = await fetchRegistryEntries();
  console.log(`registry entries: ${entries.length}`);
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
  console.log(
    `screened candidates: ${screened.candidates.length}, `
    + `duplicates: ${screened.duplicates}, `
    + `rejected: ${JSON.stringify(screened.rejected)}`,
  );

  // Probe a quota-selected pool larger than the need, then keep
  // only alive entries, refilling by quota from the alive pool.
  const pool = selectByQuota(
    screened.candidates, officialByCategory,
    officialTotal + need * poolFactor, poolFactor,
  ).selected;
  console.log(`probing ${pool.length} endpoints…`);
  const health = await probeAll(pool, 32);
  const alive = pool.filter(
    (candidate) => health.get(candidate.registryName) !== 'offline',
  );
  console.log(`alive: ${alive.length}/${pool.length}`);

  const { selected, byCategory } = selectByQuota(
    alive, officialByCategory, CATALOG_TARGET,
  );
  const checkedAt = new Date().toISOString();
  const entities = selected.map((candidate) => candidateEntity(
    candidate,
    health.get(candidate.registryName) ?? 'unknown',
    checkedAt,
  ));
  const snapshot = {
    generatedAt: checkedAt,
    target: CATALOG_TARGET,
    officialCount: officialTotal,
    communityCount: entities.length,
    byCategory,
    screenedOut: screened.rejected,
    duplicates: screened.duplicates,
    probed: pool.length,
    probeFailed: pool.length - alive.length,
    entries: entities,
  };
  writeFileSync(out, `${JSON.stringify(snapshot, null, 1)}\n`);
  console.log(
    `wrote ${out}: official ${officialTotal} + community `
    + `${entities.length} = ${officialTotal + entities.length}`,
  );
  console.log(`byCategory: ${JSON.stringify(byCategory)}`);
}

void main().then(() => process.exit(0)).catch((error) => {
  console.error(error);
  process.exit(1);
});
