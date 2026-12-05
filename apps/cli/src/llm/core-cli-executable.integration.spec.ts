import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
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
