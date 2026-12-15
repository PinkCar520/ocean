import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConfigModule } from '@nestjs/config';
import { gatewayEnvFilePaths } from './gateway-env-files';

describe('Gateway process environment files', () => {
  const fromBoth = 'OCEAN_C07_TEST_BOTH';
  const localOnly = 'OCEAN_C07_TEST_LOCAL';
  const exported = 'OCEAN_C07_TEST_EXPORTED';
  let root: string;
  let cwd: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'ocean-gateway-env-'));
    cwd = join(root, 'apps', 'gateway');
    mkdirSync(cwd, { recursive: true });
    writeFileSync(join(root, '.env'), `${fromBoth}=root\n${exported}=root\n`);
    writeFileSync(join(cwd, '.env'), `${fromBoth}=local\n${localOnly}=local\n${exported}=local\n`);
  });

  afterEach(() => {
    for (const key of [fromBoth, localOnly, exported]) delete process.env[key];
    rmSync(root, { recursive: true, force: true });
  });

  it('keeps injected variables first, then the documented repository file, then the service file', async () => {
    writeFileSync(join(root, 'pnpm-workspace.yaml'), 'packages: [apps/*]\n');
    process.env[exported] = 'process';
    await ConfigModule.forRoot({ envFilePath: gatewayEnvFilePaths(cwd) });
    expect(process.env[fromBoth]).toBe('root');
    expect(process.env[localOnly]).toBe('local');
    expect(process.env[exported]).toBe('process');
  });

  it('does not load an ancestor env file outside the repository layout', async () => {
    await ConfigModule.forRoot({ envFilePath: gatewayEnvFilePaths(cwd) });
    expect(process.env[fromBoth]).toBe('local');
    expect(gatewayEnvFilePaths(root)).toEqual([join(root, '.env')]);
  });
});
