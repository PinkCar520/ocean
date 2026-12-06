import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';
import { discoverSkills } from '../skills/loader.js';

it('adds and removes a local Skill contribution through the plugin CLI lifecycle', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'ocean-plugin-lifecycle-')));
  try {
    const home = join(root, 'home');
    const workspace = join(root, 'workspace');
    const plugin = join(root, 'bundle');
    const skill = join(plugin, 'skills', 'fixture-review');
    await Promise.all([mkdir(home), mkdir(workspace), mkdir(skill, { recursive: true })]);
    await mkdir(join(plugin,'commands'),{recursive:true});
    await mkdir(join(plugin,'extra'),{recursive:true});
    await writeFile(join(plugin,'commands','review.md'),'Review fixture from default commands.');
    await writeFile(join(plugin,'extra','inspect.md'),'Inspect fixture from extra commands.');
    await writeFile(join(plugin, 'ocean-plugin.json'), JSON.stringify({
      id: 'fixture-plugin', version: '1.0.0', skills: 'skills', commands:['commands','extra'],
    }), { mode: 0o600 });
    await writeFile(join(skill, 'SKILL.md'), [
      '---', 'name: fixture-review', 'description: Local plugin test fixture',
      'allowed-tools: [file_read]', '---', 'Review the synthetic fixture.',
    ].join('\n'), { mode: 0o600 });
    const cli = fileURLToPath(new URL('../index.ts', import.meta.url));
    const tsx = createRequire(import.meta.url).resolve('tsx');
    const env = { ...process.env, HOME: home, USERPROFILE: home };
    const run = async (...args: string[]) => (await promisify(execFile)(
      process.execPath, ['--import', tsx, cli, 'plugins', ...args],
      { cwd: workspace, env, timeout: 8000 },
    )).stdout.trim();
    const contribution = () => discoverSkills(workspace, home).find(s => s.manifest.name === 'fixture-review');

    expect(contribution()).toBeUndefined();
    expect(await run('install', plugin)).toBe('fixture-plugin@1.0.0');
    expect(contribution()).toMatchObject({ source: 'plugin',
      manifest: { name: 'fixture-review', 'allowed-tools': ['file_read'] } });
    expect(discoverSkills(workspace,home).map(s=>s.manifest.name)).toEqual(expect.arrayContaining(['fixture-plugin:review','fixture-plugin:inspect']));
    await run('disable', 'fixture-plugin');
    expect(discoverSkills(workspace,home).some(s=>s.manifest.name.startsWith('fixture-plugin:'))).toBe(false);
    expect(contribution()).toBeUndefined();
    expect(JSON.parse(await run('list'))).toEqual([expect.objectContaining({ id: 'fixture-plugin', enabled: false })]);
    await run('enable', 'fixture-plugin');
    expect(contribution()?.source).toBe('plugin');
    await run('uninstall', 'fixture-plugin');
    expect(contribution()).toBeUndefined();
    expect(JSON.parse(await run('list'))).toEqual([]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 45000);
