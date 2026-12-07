import { execFile, execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm, writeFile, symlink } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';
import { discoverSkills } from '../skills/loader.js';
import { LifecycleHooks } from '../utils/lifecycle-hooks.js';
import { pluginContributions } from './registry.js';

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
    await mkdir(join(plugin,'hooks'),{recursive:true});
    await writeFile(join(plugin,'commands','review.md'),'Review fixture from default commands.');
    await writeFile(join(plugin,'extra','inspect.md'),'Inspect fixture from extra commands.');
    const manifest = { id: 'fixture-plugin', version: '1.0.0', skills: 'skills', commands:['commands','extra'],
      hooks: ['hooks', 'hooks/hooks.json', 'custom-hooks.json', 'escaped-hooks.json', '../outside-hooks.json'] };
    await writeFile(join(plugin, 'ocean-plugin.json'), JSON.stringify(manifest), { mode: 0o600 });
    const hook = (event: string) => JSON.stringify({ hooks: { [event]: [{ hooks: [{ type: 'command', command: 'exit 2' }] }] } });
    const defaultHook = join(plugin, 'hooks', 'hooks.json');
    const customHook = join(plugin, 'custom-hooks.json');
    await writeFile(defaultHook, hook('Stop'), { mode: 0o600 });
    await writeFile(customHook, hook('UserPromptSubmit'), { mode: 0o600 });
    await writeFile(join(root,'outside-hooks.json'), hook('PreToolUse'), { mode: 0o600 });
    await symlink(join(root,'outside-hooks.json'),join(plugin,'escaped-hooks.json'));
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

    const hookBlocked = async (event: 'Stop' | 'UserPromptSubmit' | 'PreToolUse') => (await LifecycleHooks.load(workspace,home).run(event,{})).blocked;
    expect(await hookBlocked('Stop')).toBe(false);
    expect(contribution()).toBeUndefined();
    expect(await run('install', plugin)).toBe('fixture-plugin@1.0.0');
    expect(contribution()).toMatchObject({ source: 'plugin',
      manifest: { name: 'fixture-review', 'allowed-tools': ['file_read'] } });
    expect(discoverSkills(workspace,home).map(s=>s.manifest.name)).toEqual(expect.arrayContaining(['fixture-plugin:review','fixture-plugin:inspect']));
    expect(pluginContributions('hooks',home)).toEqual([defaultHook,customHook]);
    expect(await hookBlocked('Stop')).toBe(true);
    expect(await hookBlocked('UserPromptSubmit')).toBe(true);
    expect(await hookBlocked('PreToolUse')).toBe(false);
    // Terminate a genuine registry writer before publication; the next CLI
    // operation must reclaim only the exited owner and preserve the entry.
    const registry = new URL('./registry.ts', import.meta.url).href;
    const script = "import { updatePluginRegistry } from " + JSON.stringify(registry)
      + "; await updatePluginRegistry(entries => { entries.length = 0; process.exit(77); }, process.argv[1]);";
    try {
      execFileSync(process.execPath, ['--import', tsx, '--input-type=module', '-e', script, home], { cwd: workspace, env, timeout: 8000 });
      throw new Error('Expected interrupted registry writer');
    } catch (error) { expect((error as {status?:number}).status).toBe(77); }
    expect(JSON.parse(await run('list'))).toEqual([expect.objectContaining({ id: 'fixture-plugin', enabled: true })]);
    await run('disable', 'fixture-plugin');
    expect(await hookBlocked('Stop')).toBe(false);
    expect(discoverSkills(workspace,home).some(s=>s.manifest.name.startsWith('fixture-plugin:'))).toBe(false);
    expect(contribution()).toBeUndefined();
    expect(JSON.parse(await run('list'))).toEqual([expect.objectContaining({ id: 'fixture-plugin', enabled: false })]);
    await run('enable', 'fixture-plugin');
    expect(contribution()?.source).toBe('plugin');
    expect(await hookBlocked('Stop')).toBe(true);
    await writeFile(join(plugin,'ocean-plugin.json'),JSON.stringify({...manifest,version:'2.0.0'}),{mode:0o600});
    expect(contribution()).toBeUndefined();
    expect(await hookBlocked('Stop')).toBe(false);
    await run('update','fixture-plugin');
    expect(JSON.parse(await run('list'))).toEqual([expect.objectContaining({id:'fixture-plugin',version:'2.0.0',enabled:true})]);
    expect(contribution()?.source).toBe('plugin');
    expect(await hookBlocked('Stop')).toBe(true);
    await run('uninstall', 'fixture-plugin');
    expect(await hookBlocked('Stop')).toBe(false);
    expect(contribution()).toBeUndefined();
    expect(JSON.parse(await run('list'))).toEqual([]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 45000);
