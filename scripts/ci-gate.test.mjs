import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, mkdtempSync, rmSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
test('all image publishing jobs require the same reusable quality gate', () => {
 const deploy = read('.github/workflows/deploy.yml');
 // ci.yml must not also trigger on main push: deploy.yml already calls it
 // as a reusable workflow there, so a standalone run would duplicate CI.
 const ci = read('.github/workflows/ci.yml');
 assert.match(ci, /\n  push:\n    branches: \[develop\]\n  workflow_dispatch:/);
 assert.match(deploy, /quality:\s*\n\s+uses: \.\/\.github\/workflows\/ci.yml/);
 // Caller permissions cap nested jobs: real-model-eval requests
 // actions: read, so deploy's quality job must grant it or the run
 // fails at startup before any job executes.
 assert.match(deploy, /quality:[\s\S]*?\n    permissions:\n      contents: read\n      actions: read\n/);
 for (const name of ['build-and-push-gateway', 'build-and-push-web', 'build-and-push-inference', 'mirror-upstream']) {
  const job = deploy.split(`  ${name}:`)[1].split(/\n  [\w-]+:/)[0];
  assert.match(job, /needs: \[prep, quality\]/);
  assert.doesNotMatch(job, /continue-on-error|always\(\)/);
 }
});
test('quality checks include types, unit tests, HTTP and fault regressions without bypass', () => {
 const ci = read('.github/workflows/ci.yml');
 for (const command of ['ci:typecheck', 'ci:unit', 'ci:e2e', 'ci:faults']) assert.ok(ci.includes(`pnpm run ${command}`));
 assert.match(read('.github/actions/setup-pnpm/action.yml'), /pnpm install --frozen-lockfile/);
 assert.doesNotMatch(ci, /continue-on-error|passWithNoTests|\|\| true/);
});

test('the full PostgreSQL gate builds and requires the local CLI before Worker E2E', () => {
 const ci = read('.github/workflows/ci.yml');
 const script = read('apps/gateway/scripts/verify-postgres.sh');
 const postgres = ci.split('\n  postgres:')[1].split(/\n  [\w-]+:/)[0];
 assert.match(postgres, /name: Install OLO service for real cross-service acceptance\s+run: \|\s+python -m venv "\$RUNNER_TEMP\/olo-live-venv"\s+"\$RUNNER_TEMP\/olo-live-venv\/bin\/python" -m pip install '\.\/products\/olo'/);
 assert.match(postgres, /name: Isolated PostgreSQL Worker and provider protocol acceptance\s+run: \|\s+export OCEAN_E2E_OLO_PYTHON="\$RUNNER_TEMP\/olo-live-venv\/bin\/python"\s+test -x "\$OCEAN_E2E_OLO_PYTHON"\s+bash apps\/gateway\/scripts\/verify-postgres\.sh --ci\s*\n/);
 assert.match(script, /if .*--browser.*; then[\s\S]+?exit 0\nfi/);
 const full = script.slice(script.indexOf('exit 0\nfi') + 'exit 0\nfi'.length);
 assert.match(full, /pnpm --filter @ocean\/cli build[\s\S]+?export OCEAN_E2E_CLI_ENTRY="\$PWD\/apps\/cli\/dist\/index\.js"[\s\S]+?if \[\[ ! -s "\$OCEAN_E2E_CLI_ENTRY" \]\]; then[\s\S]+?exit 1\nfi[\s\S]+?pnpm --filter gateway exec jest --config \.\/test\/jest-e2e\.json --runInBand/);
});

test('TCR publication is main-only, quality-gated and does not run on a production host', () => {
 const deploy = read('.github/workflows/deploy.yml');
 assert.doesNotMatch(deploy, /runs-on: self-hosted|DOCKERHUB_|type=raw,value=latest|pull_request_target/);
 assert.match(deploy, /push:\s*\n\s+branches:\s*\n\s+- main\s*\n\s+workflow_dispatch:/);
 for (const name of ['build-and-push-gateway', 'build-and-push-web', 'build-and-push-inference', 'mirror-upstream']) {
  const job = deploy.split(`  ${name}:`)[1].split(/\n  [\w-]+:/)[0];
  assert.match(job, /\n    environment:\n      name: production\n      deployment: false\n/);
  assert.ok(job.includes("registry: ${{ needs.prep.outputs.registry }}"));
  assert.match(job, /secrets\.TCR_USERNAME/);
  assert.match(job, /secrets\.TCR_PASSWORD/);
 }
 assert.match(deploy, /verify-publication:[\s\S]*needs: \[prep, build-and-push-gateway, build-and-push-web, build-and-push-inference, mirror-upstream\]/);
 assert.match(deploy, /docker buildx imagetools inspect "\$image@\$digest"/);
 assert.match(deploy, /ocean-release\.json/);
});

test('upstream TCR mirroring uses a standalone shell-checked script', () => {
 const deploy = read('.github/workflows/deploy.yml');
 const ci = read('.github/workflows/ci.yml');
 const script = read('scripts/mirror-tcr-upstream-images.sh');
 assert.ok(deploy.includes('run: bash scripts/mirror-tcr-upstream-images.sh'));
 assert.ok(ci.includes("find apps scripts -type f -name '*.sh' -print0 | xargs -0 -r -n1 bash -n"));
 assert.ok(script.includes('for service in postgres redis; do'));
 assert.ok(script.includes('\ndone\n'));
 assert.ok(script.includes('docker buildx imagetools create'));
 assert.ok(script.includes('if [[ "$actual_digest" != "$expected_digest" ]]'));
 const mirrorJob = deploy.slice(deploy.indexOf('  mirror-upstream:'), deploy.indexOf('  verify-publication:'));
 assert.match(mirrorJob,/uses: actions\/checkout@[a-f0-9]{40} # v6/);
});

test('upstream mirroring is bounded and reuses verified registry digests', () => {
 const deploy = read('.github/workflows/deploy.yml');
 const script = read('scripts/mirror-tcr-upstream-images.sh');
 assert.ok(deploy.includes('id: mirror\n        timeout-minutes: 40'));
 assert.ok(script.includes('timeout --kill-after=15s 300s'));
 assert.ok(script.includes('for attempt in 1 2 3; do'));
 assert.ok(script.includes('copy_with_retry "$cached_ref" "$target"'));
 assert.ok(script.includes('actual_digest="$(inspect_digest "$target")"'));
});

test('TCR region selection uses a validated registry for every authenticated job', () => {
 const deploy = read('.github/workflows/deploy.yml');
 assert.equal(deploy.split("registry: ${{ needs.prep.outputs.registry }}").length - 1, 5);
 assert.ok(deploy.includes('ccr.ccs.tencentyun.com|hkccr.ccs.tencentyun.com)'));
 assert.ok(deploy.includes('image_prefix=$registry/$TCR_NAMESPACE'));
 const bench = read('.github/workflows/tcr-benchmark.yml');
 assert.ok(bench.includes("if: github.ref == 'refs/heads/main'"));
 assert.match(bench, /\n    environment:\n      name: production\n      deployment: false\n/);
 assert.ok(bench.includes('network-test-$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT'));
 assert.ok(bench.includes('timeout --kill-after=10s 600s docker push'));
});

test('production promotion is gated, signed and does not connect to the host', () => {
 const deploy = read('.github/workflows/deploy.yml');
 const job = deploy.split('  promote-production:')[1];
 assert.match(job, /needs: \[verify-publication\]/);
 assert.ok(job.includes("github.ref == 'refs/heads/main' && vars.OCEAN_CD_ENABLED == 'true'"));
 assert.match(job, /\n    environment:\n      name: production\n      deployment: false\n/);
 assert.match(job, /contents: write/);
 assert.match(job, /package-production-release\.py/);
 assert.match(job, /gh release create .*--draft --latest=false/);
 assert.match(job, /gh release edit .*--draft=false --latest=false/);
 assert.doesNotMatch(job, /OCEAN_DEPLOY_SSH_KEY|ssh -T|runs-on: self-hosted/);
 assert.match(read('deploy/ocean-production-pull.timer'), /OnUnitInactiveSec=5min/);
});

test('credential-only workflow jobs retain production environment without creating deployment records', () => {
 const expected = {
  'deploy.yml': ['build-and-push-gateway', 'build-and-push-web', 'build-and-push-inference', 'mirror-upstream', 'verify-publication', 'promote-production'],
  'production-cd-acceptance.yml': ['acceptance'],
  'tcr-benchmark.yml': ['benchmark'],
  'cli-agent-eval.yml': ['real-model'],
 };
 for (const file of readdirSync(new URL('../.github/workflows/', import.meta.url)).filter(name => /\.ya?ml$/.test(name))) {
  const source = read('.github/workflows/' + file);
  // Enforce the canonical mapping on every job-level environment reference.
  // Production deployment records must come from actual host reporting, not Actions jobs.
  const blocks = [...source.matchAll(/^    environment:[^\n]*(?:\n {6,}[^\n]*)*/gm)].map(match => match[0]);
  const environment = file === 'cli-agent-eval.yml' ? 'ocean-cli-eval' : 'production';
  for (const block of blocks) {
   assert.equal(block, '    environment:\n      name: ' + environment + '\n      deployment: false', file + ': noncanonical environment reference');
  }
  const jobs = expected[file] ?? [];
  assert.equal(blocks.length, jobs.length, file + ': unexpected environment job count');
  for (const name of jobs) {
   const start = source.indexOf('\n  ' + name + ':\n');
   assert.ok(start >= 0, file + ': missing ' + name);
   const job = source.slice(start + name.length + 4).split(/\n  [\w-]+:/)[0];
   assert.ok(job.includes('\n    environment:\n      name: ' + environment + '\n      deployment: false\n'));
   assert.ok(job.includes("github.ref == 'refs/heads/main'"), file + ': missing main-only guard for ' + name);
  }
 }
});

test('PostgreSQL CI owns all explicitly database-gated suites while standalone keeps the full checks', () => {
 const ci = read('.github/workflows/ci.yml');
 const script = read('apps/gateway/scripts/verify-postgres.sh');
 const core = ci.split('\n  quality-types:\n')[1].split('\n  postgres:')[0];
 for (const command of ['ci:typecheck','ci:unit','ci:e2e','ci:faults']) assert.ok(core.includes('pnpm run '+command));
 const block = script.split("if [ \"${1:-}\" = '--ci' ]; then\n")[1];
 assert.ok(block);
 const [focused, rest] = block.split('\nelse\n');
 assert.ok(focused.includes("jest --runInBand --testPathPatterns='\\.postgres\\.integration\\.spec\\.ts$'"));
 assert.ok(focused.includes("jest --config ./test/jest-e2e.json --runInBand --testPathPatterns='\\.postgres\\.e2e-spec\\.ts$'"));
 assert.doesNotMatch(focused,/vitest run|tsc --noEmit|passWithNoTests/);
 const [full, common] = rest.split('\nfi\n');
 for (const command of ['gateway exec jest --runInBand','gateway exec jest --config ./test/jest-e2e.json --runInBand','@ocean/cli exec vitest run','@ocean/cli exec tsc --noEmit','gateway exec tsc --noEmit']) assert.ok(full.includes(command));
 assert.match(common,/pnpm --filter gateway exec prisma validate/);
 assert.match(common,/git diff --check/);
 // Fail the gate if a new explicit PG opt-in test falls outside the focused Jest patterns.
 const files = execFileSync('git',['grep','-l','-E','OCEAN_[A-Z0-9_]+_PG_TEST','--','apps/gateway/src','apps/gateway/test','apps/cli/src'],{cwd:new URL('../',import.meta.url),encoding:'utf8'}).trim().split('\n');
 const suites = files.filter(file=>/(\.spec\.ts|\.e2e-spec\.ts)$/.test(file));
 const known = ['apps/gateway/src/worker/run-ownership.postgres.integration.spec.ts','apps/gateway/src/worker/tool-idempotency.postgres.integration.spec.ts','apps/gateway/src/tool/device-rpc.postgres.integration.spec.ts','apps/gateway/test/worker.postgres.e2e-spec.ts'];
 for (const file of known) assert.ok(suites.includes(file),file+' must remain in PG acceptance');
 for (const file of suites) {
  assert.match(file,/^apps\/gateway\/(?:src\/.*\.postgres\.integration\.spec\.ts|test\/.*\.postgres\.e2e-spec\.ts)$/,file);
  const flags = [...read(file).matchAll(/OCEAN_[A-Z0-9_]+_PG_TEST/g)].map(match=>match[0]);
  for (const flag of new Set(flags)) assert.ok(script.includes(flag+'=1'),flag+' must be enabled in isolated PG acceptance');
 }
});


test('real-model evaluation is isolated from production credentials and untrusted PRs', () => {
 const wf = read('.github/workflows/cli-agent-eval.yml');
 assert.match(wf, /on:\n  workflow_dispatch:\n  workflow_call:\n    secrets:\n      OCEAN_EVAL_API_KEY:\n        required: true\npermissions:\n  contents: read\n  actions: read/);
 assert.equal(wf.match(/^    if: (.+)$/m)?.[1], "${{ !cancelled() && ((github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/main') || (github.event_name == 'pull_request' && github.repository == 'PinkCar520/ocean' && github.event.pull_request.head.repo.full_name == github.repository && github.event.pull_request.base.ref == 'main' && github.event.pull_request.draft == false)) }}");
 const ci = read('.github/workflows/ci.yml');
 const caller = ci.split("\n  real-model-eval:\n")[1].split(/\n  [\w-]+:/)[0];
 // Early Eval is independent of the mandatory deterministic quality aggregate.
 assert.doesNotMatch(caller, /^    needs:/m);
 assert.equal(caller.match(/^    if: (.+)$/m)?.[1], "${{ !cancelled() && github.event_name == 'pull_request' && github.repository == 'PinkCar520/ocean' && github.event.pull_request.head.repo.full_name == github.repository && github.event.pull_request.base.ref == 'main' && github.event.pull_request.draft == false && vars.OCEAN_MODEL_EVAL_ENABLED == 'true' }}");
 assert.match(caller, /uses: \.\/\.github\/workflows\/cli-agent-eval\.yml/);
 assert.doesNotMatch(caller, /continue-on-error|secrets: inherit/);
 const secretMap = caller.match(/^    secrets:\n((?: {6}[^\n]+\n)+)/m)?.[1];
 assert.equal(secretMap, "      OCEAN_EVAL_API_KEY: ${{ secrets.OCEAN_EVAL_API_KEY }}\n");
 assert.doesNotMatch(caller, /secrets\.(?!OCEAN_EVAL_API_KEY\b)/);
 assert.match(wf, /ref: \$\{\{ github\.sha \}\}/);
 assert.match(wf, /environment:\n      name: ocean-cli-eval\n      deployment: false/);
 assert.doesNotMatch(wf, /^  pull_request(?:_target)?:|schedule:|contents: write|secrets\.(?!OCEAN_EVAL_API_KEY\b)/m);
 assert.match(wf, /OCEAN_EVAL_API_KEY: \$\{\{ secrets.OCEAN_EVAL_API_KEY \}\}/);
});

test('real-model Eval fails closed and writes redacted evidence for invalid configuration', () => {
 const dir = mkdtempSync(join(tmpdir(), 'ocean-eval-config-'));
 const script = fileURLToPath(new URL('../apps/cli/scripts/harborOfflineSuite.py', import.meta.url));
 try {
  for (const [index, env, expected] of [
   [0, {}, ['MISSING_OCEAN_EVAL_API_KEY', 'MISSING_OCEAN_EVAL_MODEL', 'MISSING_OCEAN_EVAL_BASE_URL']],
   [1, { OCEAN_EVAL_API_KEY: 'sentinel-secret', OCEAN_EVAL_MODEL: 'test-model', OCEAN_EVAL_BASE_URL: 'https://user:sentinel-password@example.invalid/v1' }, ['INVALID_OCEAN_EVAL_BASE_URL']],
   [2, { OCEAN_EVAL_API_KEY: 'sentinel-secret', OCEAN_EVAL_MODEL: 'test-model', OCEAN_EVAL_BASE_URL: 'not-a-url' }, ['INVALID_OCEAN_EVAL_BASE_URL']],
   [3, { OCEAN_EVAL_API_KEY: 'sentinel-secret', OCEAN_EVAL_MODEL: 'test-model' }, ['MISSING_OCEAN_EVAL_BASE_URL']],
   [4, { OCEAN_EVAL_API_KEY: 'sentinel-secret', OCEAN_EVAL_MODEL: 'test-model', OCEAN_EVAL_BASE_URL: 'http://example.invalid/v1' }, ['INVALID_OCEAN_EVAL_BASE_URL']],
   [5, { OCEAN_EVAL_API_KEY: 'sentinel-secret', OCEAN_EVAL_MODEL: 'test-model invalid', OCEAN_EVAL_BASE_URL: 'https://example.invalid/v1' }, ['INVALID_OCEAN_EVAL_MODEL']],
  ]) {
   const output = join(dir, index + '.json');
   const result = spawnSync('python3', [script, join(dir, 'unprepared-runtime'), '--real', output], { env: { PATH: process.env.PATH ?? '/usr/bin:/bin', ...env }, encoding: 'utf8', timeout: 5000 });
   assert.ifError(result.error);
   assert.equal(result.status, 1);
   const raw = readFileSync(output, 'utf8');
   const report = JSON.parse(raw);
   assert.equal(report.status, 'failed');
   assert.equal(report.stage, 'configuration');
   assert.deepEqual(report.issues, expected);
   assert.equal(report.passed, 0);
   assert.ok(report.total > 0);
   assert.deepEqual(report.results, []);
   assert.doesNotMatch(raw + result.stdout + result.stderr, /sentinel-secret|sentinel-password|test-model/);
  }
 } finally { rmSync(dir, { recursive: true, force: true }); }
 const wf = read('.github/workflows/cli-agent-eval.yml');
 assert.match(wf, /OCEAN_EVAL_BASE_URL: \$\{\{ vars\.OCEAN_EVAL_BASE_URL \}\}/);
 assert.doesNotMatch(wf, /api\.openai\.com/);
});


test('both Harbor jobs explicitly provision the locked Python interpreter before installation', () => {
 for (const [file, nextStep] of [
  ['.github/workflows/ci.yml', 'Harbor offline positive and negative evidence'],
  ['.github/workflows/cli-agent-eval.yml', 'Prepare isolated Harbor runtime (no provider credential)'],
 ]) {
  const wf = read(file);
  const setupStart = wf.indexOf('      - name: Set up Harbor Python\n');
  const installStart = wf.indexOf('      - name: ' + nextStep + '\n');
  assert.ok(setupStart >= 0 && installStart > setupStart, file);
  const setup = wf.slice(setupStart, installStart);
  assert.match(setup, /uses: actions\/setup-python@[a-f0-9]{40} # v7\n        with:\n          python-version: '3\.12'\n          architecture: x64\n/);
  if (file.endsWith('cli-agent-eval.yml')) assert.match(setup, /if: steps\.prior\.outputs\.skip != 'true'/);
  assert.match(wf.slice(installStart), /python apps\/cli\/scripts\/harborInstall\.py /);
  assert.doesNotMatch(wf, /python3\.12 apps\/cli\/scripts\/harborInstall\.py/);
 }
});
