import type { Command } from 'commander';
import { discoverSkills } from '../skills/loader.js';
import { installedPluginManifest, listPlugins } from '../plugins/registry.js';
import { resolveApiKey } from '../utils/auth.js';

/**
 * Unified extension directory on the CLI: same identity keys and
 * state口径 as Explore. Cloud entries come from the gateway; local
 * skills and plugins project into the same shape with local keys.
 * Offline is explicit, never silently empty.
 */

function assertCloudKey(key: string) {
  if (key.startsWith('local.')) {
    throw new Error(
      `Local entry ${key} is managed locally (ocean skills list / ocean plugins), not through the gateway.`,
    );
  }
}

async function gateway(path: string, method = 'GET', body?: object) {
  const key = await resolveApiKey();
  if (!key) {
    throw new Error('Ocean extensions requires authentication. Run ocean login first.');
  }
  const base = (process.env.OCEAN_GATEWAY_URL || 'http://localhost:3000')
    .replace(/\/$/, '');
  const response = await fetch(`${base}/api/extensions${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${key}`,
      'x-api-key': key,
      'content-type': 'application/json',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    throw new Error(`Gateway extensions request failed: HTTP ${response.status}`);
  }
  return response.json() as Promise<any>;
}

export function localExtensionProjection(workspace: string) {
  const skills = discoverSkills(workspace).map((skill) => ({
    key: `local.skill.${skill.manifest.name}`,
    name: skill.manifest.name,
    forms: ['instruction'],
    state: 'authorized',
    source: skill.source ?? 'local',
    syncState: 'offline',
  }));
  const plugins = listPlugins().map((plugin) => {
    let forms = ['distribution'];
    try {
      const { manifest } = installedPluginManifest(plugin.id);
      if (manifest.skills) forms.push('instruction');
      if (manifest.mcpServers?.length) forms.push('protocol');
    } catch {
      // Broken local package: surface it, do not drop it silently.
      return {
        key: `local.plugin.${plugin.id}`,
        name: plugin.id,
        forms,
        state: 'needs_attention',
        source: 'local',
        syncState: 'offline',
      };
    }
    return {
      key: `local.plugin.${plugin.id}`,
      name: plugin.id,
      forms,
      state: plugin.enabled ? 'authorized' : 'unlockable',
      source: 'local',
      syncState: 'offline',
    };
  });
  return [...skills, ...plugins];
}

export function registerExtensionCommands(program: Command): void {
  const extensions = program
    .command('extensions')
    .description('Unified extension directory (same keys and state as Explore)');

  extensions.command('list')
    .option('-w, --workspace <path>', 'Workspace directory', process.cwd())
    .option('--local', 'Only local entries, no gateway request')
    .option('-q, --query <text>', 'Search text')
    .action(async (options: { workspace: string; local?: boolean; query?: string }) => {
      const local = localExtensionProjection(options.workspace);
      if (options.local) {
        process.stdout.write(`${JSON.stringify({ data: local }, null, 2)}\n`);
        return;
      }
      try {
        const query = options.query
          ? `?q=${encodeURIComponent(options.query)}`
          : '';
        const remote = await gateway(query);
        process.stdout.write(
          `${JSON.stringify({ data: [...(remote.data ?? []), ...local] }, null, 2)}\n`,
        );
      } catch (error) {
        process.stderr.write(
          `Gateway unreachable (${error instanceof Error ? error.message : 'unknown'}); showing local entries only.\n`,
        );
        process.stdout.write(`${JSON.stringify({ data: local }, null, 2)}\n`);
      }
    });

  extensions.command('get')
    .argument('<key>')
    .action(async (key: string) => {
      assertCloudKey(key);
      const result = await gateway(`/${encodeURIComponent(key)}`);
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    });

  for (const action of ['enable', 'disable'] as const) {
    extensions.command(action)
      .argument('<key>')
      .action(async (key: string) => {
        assertCloudKey(key);
        const result = await gateway(
          `/${encodeURIComponent(key)}/install`,
          'PUT',
          { enabled: action === 'enable' },
        );
        process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      });
  }

  extensions.command('revoke')
    .argument('<key>')
    .action(async (key: string) => {
      assertCloudKey(key);
      const result = await gateway(
        `/${encodeURIComponent(key)}/grant`, 'DELETE',
      );
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    });
}
