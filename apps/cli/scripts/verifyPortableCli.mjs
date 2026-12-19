import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url));
if (!process.argv[2]) throw Error('Usage: node apps/cli/scripts/verifyPortableCli.mjs ARCHIVE.tar.gz');
const archive = resolve(process.argv[2]);
const temp = realpathSync(mkdtempSync(join(tmpdir(), 'ocean-cli-install-')));
const install = join(temp, 'relocated', 'ocean');
const home = join(temp, 'home');
const cwd = join(temp, 'project');
const bin = join(temp, 'bin');
const env = { ...process.env, HOME: home, USERPROFILE: home, NO_COLOR: '1', NODE_OPTIONS: '', NODE_PATH: '',
  OCEAN_API_KEY: '', OCEAN_GATEWAY_URL: 'http://127.0.0.1:1', DEBUG: '' };
function run(command, args, options = {}) {
  const result = spawnSync(command, args, { cwd, env, encoding: 'utf8', timeout: 120000, ...options });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, command + ': ' + (result.stderr ?? '') + '\n' + (result.stdout ?? ''));
  return result.stdout ?? '';
}
function assertContained(dir) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    const stat = lstatSync(path);
    if (stat.isSymbolicLink()) {
      const target = relative(install, realpathSync(path));
      assert.ok(!isAbsolute(target) && target !== '..' && !target.startsWith('..' + sep), 'External package symlink: ' + path);
    } else if (stat.isDirectory()) assertContained(path);
  }
}
try {
  for (const path of [install, home, cwd, bin]) mkdirSync(path, { recursive: true });
  run('tar', ['-xzf', archive, '-C', install]);
  assertContained(install);
  const entry = join(install, 'dist/index.js');
  const manifest = JSON.parse(readFileSync(join(install, 'package.json'), 'utf8'));
  assert.equal(manifest.bin.ocean, './dist/index.js');
  // A relocated package must not read an unrelated ancestor's dotenv file.
  writeFileSync(join(temp, '.env'), 'OCEAN_API_KEY=UNRELATED_ANCESTOR_FIXTURE\n');
  symlinkSync(entry, join(bin, 'ocean'));
  const command = join(bin, 'ocean');
  assert.equal(run(command, ['--version']).trim(), manifest.version);
  // Token counting lazily requires tiktoken from inside Core's own
  // node_modules; a relocated package must resolve it without the
  // monorepo layout (regression: real-model eval requests=0).
  const tokenizer = new URL('node_modules/@ocean/core/dist/tokenizer.js', 'file://' + install + '/').href;
  assert.match(run(process.execPath, ['--input-type=module', '-e',
    `import { countTextTokens } from ${JSON.stringify(tokenizer)}; console.log(countTextTokens('hello ocean'));`]), /^[1-9]\d*$/m);
  assert.match(run(command, ['--help']), /Usage: ocean/);
  const noAuth = spawnSync(command, ['-p', 'must require authentication'], { cwd, env: { ...env, OCEAN_API_KEY: undefined }, encoding: 'utf8', timeout: 10000 });
  assert.ifError(noAuth.error);
  assert.equal(noAuth.status, 1);
  assert.match(noAuth.stderr, /requires authentication/i);
  // Reuse existing product scenarios; only the target executable changes.
  run('pnpm', ['--filter', '@ocean/cli', 'exec', 'vitest', 'run',
    'src/llm/core-cli-executable.integration.spec.ts',
    'src/llm/core-cli-prompt-contract.integration.spec.ts',
    'src/llm/core-cli-engineering.integration.spec.ts'], {
    cwd: root, stdio: 'inherit', timeout: 180000,
    env: { ...process.env, NODE_OPTIONS: '', NODE_PATH: '', OCEAN_CLI_TEST_TARGET: 'installed', OCEAN_CLI_TEST_ENTRY: entry },
  });
  rmSync(install, { recursive: true });
  rmSync(command);
  console.log('Portable CLI extraction, command launch, isolated credentials, existing process scenarios and removal passed');
} finally {
  rmSync(temp, { recursive: true, force: true });
}
