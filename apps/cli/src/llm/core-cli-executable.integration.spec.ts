import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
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
    await exec(process.execPath, [...cliTestArgs(), 'logout'], { cwd, env, timeout: 10000 });
    expect(await who()).toContain('Not logged in');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 40000);
