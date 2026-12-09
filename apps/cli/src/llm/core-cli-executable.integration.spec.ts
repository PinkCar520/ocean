import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';
import { cliTestArgs } from './cliTestArgs.js';

const exec = promisify(execFile);

it('starts the CLI outside the Ocean repository and handles version, help and invalid arguments', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ocean-cli-executable-'));
  try {
    const home = join(root, 'home');
    const cwd = join(root, 'workspace');
    await mkdir(home);
    await mkdir(cwd);
    const env = { ...process.env, HOME: home, USERPROFILE: home, NO_COLOR: '1', OCEAN_API_KEY: '',
      OCEAN_GATEWAY_URL: 'http://127.0.0.1:1' };
    const run = (...args: string[]) => exec(process.execPath, [...cliTestArgs(), ...args],
      { cwd, env, encoding: 'utf8', timeout: 10000 });
    const version = await run('--version');
    expect(version.stdout.trim()).toMatch(/^\d+\.\d+\.\d+$/);
    const help = await run('--help');
    expect(help.stdout).toContain('Usage: ocean');
    for (const flag of ['--print', '--continue', '--resume', '--output-format']) {
      expect(help.stdout).toContain(flag);
    }
    await expect(run('--definitely-not-an-ocean-option')).rejects.toMatchObject({
      code: 1, stderr: expect.stringMatching(/unknown option/i),
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 40000);

it('reports the stored OAuth identity only when the corresponding credential is active', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ocean-cli-identity-'));
  try {
    const home = join(root, 'home');
    const cwd = join(root, 'workspace');
    const ocean = join(home, '.ocean');
    await mkdir(ocean, { recursive: true });
    await mkdir(cwd);
    await writeFile(join(ocean, 'credentials.json'), JSON.stringify({ apiKey: 'oauth-fixture', userId: 'GATEWAY_IDENTITY_FIXTURE' }), { mode: 0o600 });
    const env = { ...process.env, HOME: home, USERPROFILE: home, NO_COLOR: '1',
      OCEAN_API_KEY: '', OCEAN_USER_ID: '', OCEAN_WORK_ID: '',
      OCEAN_GATEWAY_URL: 'http://127.0.0.1:1' };
    const who = async (overrides: Record<string,string> = {}) => (await exec(process.execPath, [...cliTestArgs(), 'whoami'],
      { cwd, env: { ...env, ...overrides }, encoding: 'utf8', timeout: 10000 })).stdout;
    expect(await who()).toContain('GATEWAY_IDENTITY_FIXTURE');
    expect(await who({ OCEAN_API_KEY: 'oauth-fixture' })).toContain('GATEWAY_IDENTITY_FIXTURE');
    expect(await who({ OCEAN_API_KEY: 'unrelated-key' })).not.toContain('GATEWAY_IDENTITY_FIXTURE');
    expect(await who({ OCEAN_USER_ID: 'EXPLICIT_IDENTITY_FIXTURE' })).toContain('EXPLICIT_IDENTITY_FIXTURE');
    const logout = (overrides: Record<string, string> = {}) => exec(process.execPath, [...cliTestArgs(), 'logout'],
      { cwd, env: { ...env, ...overrides }, encoding: 'utf8', timeout: 10000 });
    await expect(logout({ OCEAN_API_KEY: 'env-fixture' })).rejects.toMatchObject({
      code: 1, stdout: expect.stringContaining('OCEAN_API_KEY is set; unset it before logging out.'),
    });
    expect(await who()).toContain('GATEWAY_IDENTITY_FIXTURE');
    expect((await logout()).stdout.trim()).toBe('✓ Successfully logged out from your Ocean account.');
    expect(await who()).toContain('Not logged in');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 40000);

it('executes the local MCP and plugin configuration lifecycles through the public CLI', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'ocean-cli-config-e2e-')));
  try {
    const home = join(root, 'home');
    const cwd = join(root, 'workspace');
    const plugin = join(root, 'plugin');
    for (const dir of [home, cwd, plugin]) await mkdir(dir);
    const env = { ...process.env, HOME: home, USERPROFILE: home, NO_COLOR: '1',
      OCEAN_API_KEY: '', OCEAN_GATEWAY_URL: 'http://127.0.0.1:1' };
    const run = async (...args: string[]) => (await exec(process.execPath, [...cliTestArgs(), ...args],
      { cwd, env, encoding: 'utf8', timeout: 10000 })).stdout;
    const mcp = (...args: string[]) => run('mcp', ...args);
    const plugins = (...args: string[]) => run('plugins', ...args);
    expect(await mcp('list')).toBe('');
    expect(await mcp('add', '--scope', 'user', '--env', 'FIXTURE=only-test', 'fixture', process.execPath, 'echo.mjs')).toContain('Added fixture (user)');
    const config = join(home, '.ocean', 'mcp.json');
    const original = await readFile(config, 'utf8');
    expect(JSON.parse(original).mcpServers[0]).toMatchObject({id:'fixture', command:process.execPath, args:['echo.mjs'], env:{FIXTURE:'only-test'},enabled:true});
    expect((await stat(config)).mode & 0o777).toBe(0o600);
    await expect(mcp('add','--scope','user','fixture',process.execPath)).rejects.toMatchObject({code:1,stderr:expect.stringContaining('already exists')});
    expect(await readFile(config,'utf8')).toBe(original);
    await mcp('add-json','--scope','project','fixture',JSON.stringify({command:process.execPath,args:['project-echo.mjs']}));
    expect(JSON.parse(await mcp('get','fixture'))).toMatchObject({id:'fixture',scope:'project',type:'stdio'});
    expect(await mcp('list')).toContain('pending approval');
    await mcp('remove','--scope','project','fixture');
    expect(JSON.parse(await mcp('get','fixture'))).toMatchObject({id:'fixture',scope:'user'});
    await mcp('remove','--scope','user','fixture');
    expect(await mcp('list')).toBe('');
    await expect(mcp('get','fixture')).rejects.toMatchObject({code:1,stderr:expect.stringContaining('Unknown MCP server')});
    expect(JSON.parse(await plugins('list'))).toEqual([]);
    const manifest = join(plugin, 'ocean-plugin.json');
    await writeFile(manifest,JSON.stringify({id:'acceptance-fixture',version:'1.0.0'}),{mode:0o600});
    expect(await plugins('install',plugin)).toContain('acceptance-fixture@1.0.0');
    expect(JSON.parse(await plugins('list'))).toEqual([{id:'acceptance-fixture',version:'1.0.0',source:plugin,enabled:true}]);
    await expect(plugins('install',plugin)).rejects.toMatchObject({code:1,stderr:expect.stringContaining('already installed')});
    await plugins('disable','acceptance-fixture');
    expect(JSON.parse(await plugins('list'))[0].enabled).toBe(false);
    await writeFile(manifest,JSON.stringify({id:'acceptance-fixture',version:'2.0.0'}),{mode:0o600});
    await plugins('update','acceptance-fixture','--source',plugin);
    expect(JSON.parse(await plugins('list'))[0]).toMatchObject({version:'2.0.0',enabled:false});
    await plugins('enable','acceptance-fixture');
    expect(JSON.parse(await plugins('list'))[0].enabled).toBe(true);
    await plugins('uninstall','acceptance-fixture');
    expect(JSON.parse(await plugins('list'))).toEqual([]);
    expect(JSON.parse(await readFile(manifest,'utf8')).version).toBe('2.0.0');
    await expect(plugins('uninstall','acceptance-fixture')).rejects.toMatchObject({code:1,stderr:expect.stringContaining('Unknown plugin')});
  } finally { await rm(root,{recursive:true,force:true}); }
}, 120000);
