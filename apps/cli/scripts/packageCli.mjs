import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const output = process.argv[2];
if (!output) throw Error('Usage: node apps/cli/scripts/packageCli.mjs OUTPUT.tar.gz');
if (process.platform === 'win32') throw Error('Portable tar packaging is currently supported on macOS and Linux');
const archive = resolve(output);
if (existsSync(archive)) throw Error('Refusing to overwrite existing CLI archive: ' + archive);
mkdirSync(dirname(archive), { recursive: true });
const temp = mkdtempSync(join(tmpdir(), 'ocean-cli-package-'));
const stage = join(temp, 'stage');
function run(command, args) {
  const result = spawnSync(command, args, { cwd: root, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw Error(command + ' failed: ' + (result.status ?? result.signal));
}
try {
  if (!existsSync(join(root, 'apps/cli/dist/index.js'))) throw Error('Build CLI and dependencies before packaging');
  // pnpm 12 deploy produces a portable workspace dependency tree.
  run('pnpm', ['--filter', '@ocean/cli', '--prod', 'deploy', stage]);
  const manifest = JSON.parse(readFileSync(join(stage, 'package.json'), 'utf8'));
  const revision = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' });
  if (revision.status !== 0 || !/^[a-f0-9]{40}$/.test(revision.stdout.trim())) throw Error('Missing source revision');
  writeFileSync(join(stage, 'ocean-release.json'), JSON.stringify({
    version: manifest.version, revision: revision.stdout.trim(), platform: process.platform, arch: process.arch, nodeMajor: 24,
  }, null, 2) + '\n');
  chmodSync(join(stage, 'dist/index.js'), 0o755);
  run('tar', ['-czf', archive, '-C', stage, '.']);
  console.log('Ocean CLI archive: ' + archive);
} catch (error) {
  rmSync(archive, { force: true });
  throw error;
} finally {
  rmSync(temp, { recursive: true, force: true });
}
