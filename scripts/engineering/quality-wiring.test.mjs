import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {affectedProducts,determineScope} from './product-scope.mjs';
const read=p=>readFileSync(new URL('../../'+p,import.meta.url),'utf8');
test('shared quality workflow invokes all engineering checks as reusable jobs',()=>{
 const ci=read('.github/workflows/ci.yml');
 assert.match(ci,/workflow_call:/);
 for(const n of ['analysis','codemod','workspace-verification']){
  assert.ok(ci.includes('uses: ./.github/workflows/engineering-checks.yml\n    with:\n      check: '+n),n);
 }
 const checks=read('.github/workflows/engineering-checks.yml');
 assert.match(checks,/on:\s*\n\s+workflow_call:/);
 assert.doesNotMatch(checks,/continue-on-error|passWithNoTests|\|\| true/);
 assert.ok(ci.includes('uses: ./.github/workflows/engineering-browser.yml'));
 const browser=read('.github/workflows/engineering-browser.yml');
 assert.match(browser,/on:\s*\n\s+workflow_call:/);
 assert.doesNotMatch(browser,/continue-on-error|passWithNoTests|\|\| true/);
 assert.ok(ci.includes('pnpm run audit:governance'));
 assert.ok(ci.includes('pnpm run audit:source'));
 const deploy=read('.github/workflows/deploy.yml');
 assert.match(deploy,/quality:\s*\n\s+uses: \.\/\.github\/workflows\/ci.yml/);
});
test('scheduled maintenance is read-only and reuses analysis workflow',()=>{
 const wf=read('.github/workflows/engineering-checks.yml');
 assert.match(wf,/schedule:/);
 assert.match(wf,/contents: read/);
 assert.match(wf,/analysis:[\s\S]*?architecture-gate\.mjs/);
 assert.doesNotMatch(wf,/contents: write|git push|gh pr create/);
});
test('browser evidence uses runner context only after job allocation',()=>{
 const wf=read('.github/workflows/engineering-browser.yml');
 const steps=wf.indexOf('    steps:');
 assert.ok(steps>0);
 assert.doesNotMatch(wf.slice(0,steps),/\$\{\{\s*runner\./);
 assert.match(wf.slice(steps),/run: xvfb-run -a pnpm run audit:ui:browser\n        env:\n          ENGINEERING_BROWSER_OUTPUT: \$\{\{ runner\.temp \}\}\/engineering-browser/);
});

test('existing Ruleset check aggregates every quality dependency and fails closed',()=>{
 const ci=read('.github/workflows/ci.yml');
 const name='Required types, unit, HTTP and recovery checks';
 assert.equal(ci.split('name: '+name).length-1,1);
 const gate=ci.split('\n  required-quality:\n')[1];
 assert.ok(gate);
 assert.ok(gate.includes('name: '+name));
 assert.match(gate,/if: \$\{\{ always\(\) &&/);
 assert.match(gate,/needs: \[quality-core, quality-integration, quality-python, postgres, engineering-governance, infrastructure, engineering-analysis, engineering-codemod, workspace-verification, engineering-browser, product-scope, website, olo-ios, cli-native\]/);
 assert.match(gate,/permissions: \{\}/);
 assert.doesNotMatch(gate,/continue-on-error|actions\/checkout/);
 const pairs={QUALITY_CORE:'quality-core',QUALITY_INTEGRATION:'quality-integration',QUALITY_PYTHON:'quality-python',POSTGRES:'postgres',GOVERNANCE:'engineering-governance',INFRASTRUCTURE:'infrastructure',ANALYSIS:'engineering-analysis',CODEMOD:'engineering-codemod',WORKSPACE:'workspace-verification',BROWSER:'engineering-browser',SCOPE:'product-scope',WEBSITE:'website',IOS:'olo-ios',CLI_NATIVE:'cli-native'};
 const actualJobs=[...ci.matchAll(/^  ([\w-]+):\n(?=    (?:name|uses|needs|if):)/gm)].map(match=>match[1]).filter(job=>job!=='required-quality' && job!=='real-model-eval' && job!=='real-speech-eval' && job!=='real-embedding-eval');
 assert.deepEqual(actualJobs.sort(),Object.values(pairs).sort());
 for(const [key,job] of Object.entries(pairs)){
  assert.ok(gate.includes(key+': $'+'{{ needs.'+job+'.result }}'));
 }
 const script=gate.split('        run: |\n')[1].split('\n').map(line=>line.replace(/^ {10}/,'')).join('\n');
 const green={EVENT_NAME:'push',...Object.fromEntries(Object.keys(pairs).map(key=>[key,'success'])),BROWSER_REQUIRED:'true',WEBSITE_REQUIRED:'true',IOS_REQUIRED:'true'};
 const run=env=>spawnSync('bash',['-c',script],{env:{PATH:process.env.PATH,...env},encoding:'utf8'});
 assert.equal(run(green).status,0);
 // PR light tier: heavy checks may skip, light checks may not.
 const prGreen={...green,EVENT_NAME:'pull_request',QUALITY_INTEGRATION:'skipped',QUALITY_PYTHON:'skipped',POSTGRES:'skipped',CLI_NATIVE:'skipped',BROWSER:'skipped',IOS:'skipped'};
 assert.equal(run(prGreen).status,0);
 assert.equal(run({...prGreen,QUALITY_CORE:'skipped'}).status,1);
 assert.equal(run({...prGreen,QUALITY_INTEGRATION:'failure'}).status,1);
 for(const key of Object.keys(pairs)){
  for(const result of ['failure','cancelled','skipped','']){
   assert.equal(run({...green,[key]:result}).status,1,key+' '+result);
  }
  const missing={...green};
  delete missing[key];
  assert.equal(run(missing).status,1,key+' missing');
 }
 for(const key of ['BROWSER','WEBSITE','IOS']){
  const required=key+'_REQUIRED';
  assert.equal(run({...green,[required]:'false',[key]:'skipped'}).status,0);
  for(const value of ['false','', 'unknown'])assert.equal(run({...green,[required]:value}).status,1);
  assert.equal(run({...green,[required]:'false',[key]:'failure'}).status,1);
  const missing={...green};delete missing[required];assert.equal(run(missing).status,1);
 }
});

test('product validation uses one reusable execution per relevant PR',()=>{
 const ci=read('.github/workflows/ci.yml');
 for(const [job,out,file] of [['website','website','website'],['olo-ios','ios','olo-ios']]){
  const workflow=read('.github/workflows/'+file+'.yml');
  assert.match(workflow,/workflow_call:/);
  assert.doesNotMatch(workflow,/^  pull_request:/m);
  assert.match(workflow,/workflow_dispatch:/);
  const block=ci.split('\n  '+job+':\n')[1].split(/\n  [\w-]+:/)[0];
  assert.ok(block.includes('needs: product-scope'));
  assert.ok(block.includes("needs.product-scope.outputs."+out+" == 'true'"));
  assert.ok(block.includes('uses: ./.github/workflows/'+file+'.yml'));
 }
 assert.match(ci,/fetch-depth: 0/);
 assert.match(ci,/PR_HEAD_SHA: \$\{\{ github.event.pull_request.head.sha \}\}/);
});
test('scope includes shared contracts, lockfiles, deleted or renamed paths and OLO',()=>{
 assert.deepEqual(affectedProducts(['docs/README.md']),{website:false,ios:false,browser:false});
 for(const path of ['apps/web/a','packages/ui/a','packages/contracts/a','pnpm-workspace.yaml','pnpm-lock.yaml','.github/workflows/website.yml']){
  assert.deepEqual(affectedProducts([path]),{website:true,ios:false,browser:true});
 }
 for(const path of ['products/olo/a','.github/workflows/olo-ios.yml']){
  assert.deepEqual(affectedProducts([path]),{website:false,ios:true,browser:true});
 }
 assert.deepEqual(affectedProducts(['apps/web/a','products/olo/a']),{website:true,ios:true,browser:true});
});
test('PR scope fails closed on missing or stale checkout and uses an untruncated NUL diff',()=>{
 const sha='a'.repeat(40),base='b'.repeat(40);
 const git=(command,args)=>{
  assert.equal(command,'git');
  if(args[1]==='HEAD')return sha+'\n';
  if(args[1]==='HEAD^1')return base+'\n';
  assert.deepEqual(args,['diff','--name-only','--no-renames','-z',base,sha,'--']);
  return Array.from({length:350},(_,i)=>'docs/'+i).concat(['products/olo/a','packages/contracts/line\nbreak']).join('\0')+'\0';
 };
 assert.deepEqual(determineScope('pull_request',sha,base,git),{website:true,ios:true,browser:true});
 assert.throws(()=>determineScope('pull_request',sha,'c'.repeat(40),git),/does not match/);
 assert.throws(()=>determineScope('pull_request',sha,'',git),/Missing/);
 assert.deepEqual(determineScope('push',sha,null,()=>{throw Error('unexpected git')}),{website:true,ios:true,browser:true});
});

test('browser is skipped only for audited CLI visual surfaces',()=>{
 const safe=['apps/cli/src/ui/layout/StatusBar.tsx','apps/cli/src/ui/design/tokens.ts','apps/cli/docs/design-system.md'];
 assert.equal(affectedProducts(safe).browser,false);
 for(const path of ['apps/cli/src/llm/chat.ts','apps/cli/src/ui/new-component.tsx','packages/core/a','packages/ui/a','apps/gateway/a','apps/web/a','apps/desktop/a','pnpm-lock.yaml','.github/workflows/ci.yml','scripts/engineering/product-scope.mjs','unknown']) {
  assert.equal(affectedProducts([...safe,path]).browser,true,path);
 }
 assert.equal(affectedProducts([]).browser,true);
 const ci=read('.github/workflows/ci.yml');
 assert.match(ci,/engineering-browser:\n    needs: product-scope\n    if: github\.event_name != 'pull_request' && needs\.product-scope\.outputs\.browser == 'true'/);
 assert.match(ci,/browser: \$\{\{ steps\.scope\.outputs\.browser \}\}/);
});

test('browser cache stays on Node 24 action and locked platform key',()=>{
 const wf=read('.github/workflows/engineering-browser.yml');
 assert.match(wf,/runs-on: ubuntu-24\.04/);
 assert.match(wf,/uses: actions\/cache@[a-f0-9]{40} # v\d+(?:\.\d+)*/);
 assert.match(wf,/restore-keys:/);
 assert.ok(wf.includes('~/.cache/ms-playwright'));
 assert.ok(wf.includes('~/.cache/electron'));
 assert.ok(wf.includes("hashFiles('pnpm-lock.yaml')"));
 assert.match(wf,/pnpm exec playwright install --with-deps chromium/);
});

test('source intelligence is validated locally without artifact transport or quality bypass',()=>{
 const ci=read('.github/workflows/ci.yml');
 const quality=ci.split('\n  engineering-governance:\n')[1].split('\n  infrastructure:')[0];
 assert.match(quality,/name: Generate tracked source intelligence/);
 assert.match(quality,/name: Audit shared UI primitive candidates/);
 assert.match(quality,/name: Validate local source intelligence evidence/);
 assert.ok(quality.includes('JSON.parse'));
 assert.ok(quality.includes('$RUNNER_TEMP/source-intelligence.json'));
 assert.ok(quality.includes('$RUNNER_TEMP/ui-primitive-audit.json'));
 assert.doesNotMatch(quality,/upload-artifact|download-artifact|artifact-roundtrip|ARTIFACT_ID|actions: read/);
 assert.doesNotMatch(ci,/continue-on-error|passWithNoTests|\|\| true/);
});

test('parallel jobs preserve all acceptance checks and locked dependency setup',()=>{
 const ci=read('.github/workflows/ci.yml');
 const job=id=>ci.split('\n  '+id+':\n')[1].split(/\n  [\w-]+:/)[0];
 const expected={
  'quality-core':['prisma generate','pnpm run ci:typecheck','pnpm run ci:unit','reliabilityCli.mjs smoke'],
  'quality-integration':['prisma generate','pnpm run ci:e2e','pnpm run ci:faults'],
  'quality-python':['test_voice_*.py','harborOfflineSuite.py'],
  postgres:['prisma generate','bash apps/gateway/scripts/verify-postgres.sh --ci'],
  'engineering-governance':['pnpm run audit:governance','pnpm run audit:test','pnpm run audit:source','pnpm run audit:ui'],
  infrastructure:['sudo apt-get install -y nginx','python3 deploy/ingress/verify_transport.py','sh -n deploy/ingress/certbot-deploy-hook.sh','python3 deploy/ingress/verify_tls.py','node --test scripts/ci-gate.test.mjs','python3 -m py_compile deploy/acceptance_disposable.py',"python3 -m unittest discover -s deploy -p 'test_*.py' -v","find apps scripts -type f -name '*.sh'","bash scripts/verify-compose-parity.sh","bash scripts/verify-inference-image.sh"]
 };
 for(const [id,commands] of Object.entries(expected)){
  const block=job(id);
  assert.doesNotMatch(block,/^    needs:/m);
  assert.match(block,/uses: actions\/checkout@[a-f0-9]{40} # v\d+(?:\.\d+)*/);
  assert.match(block,/persist-credentials: false/);
  assert.match(block,/uses: \.\/\.github\/actions\/setup-pnpm/);
  for(const command of commands)assert.ok(block.includes(command),id+': '+command);
 }
});
test('concurrency supersedes only PR runs without sharing deployment publication group',()=>{
 const ci=read('.github/workflows/ci.yml');
 const deploy=read('.github/workflows/deploy.yml');
 assert.ok(ci.includes("group: ocean-quality-$"+"{{ github.workflow }}-$"+"{{ github.event_name == 'pull_request' && format('pr-{0}', github.event.pull_request.number) || format('run-{0}', github.run_id) }}"));
 assert.ok(ci.includes("cancel-in-progress: $"+"{{ github.event_name == 'pull_request' }}"));
 assert.match(deploy,/concurrency:\n  group: ocean-image-publication-[^\n]+\n  cancel-in-progress: false/);
});

test('browser matrix isolates behavior from visual acceptance without dropping any required phase',()=>{
 const wf=read('.github/workflows/engineering-browser.yml');
 const ci=read('.github/workflows/ci.yml');
 assert.match(wf,/strategy:\n      fail-fast: false\n      matrix:\n        mode: \[behavior, visual\]/);
 assert.match(wf,/if: matrix.mode == 'behavior'\n        run: xvfb-run -a pnpm run audit:ui:browser/);
 assert.match(wf,/if: matrix.mode == 'behavior'\n        run: xvfb-run -a bash apps\/gateway\/scripts\/verify-postgres.sh --browser/);
 assert.match(wf,/if: matrix.mode == 'visual'\n        run: xvfb-run -a node scripts\/engineering\/browser\/run.mjs/);
 assert.match(wf,/OCEAN_BROWSER_VISUAL_TEST: '1'/);
 assert.match(wf,/if: \$\{\{ always\(\) && matrix.mode == 'behavior' \}\}\n        with:\n          name: engineering-browser-behavior\n          path: \|\n            \$\{\{ runner.temp \}\}\/engineering-browser\n            \$\{\{ runner.temp \}\}\/engineering-browser-gateway\n          if-no-files-found: error\n          retention-days: 14/);
 assert.match(wf,/if: \$\{\{ always\(\) && matrix.mode == 'visual' \}\}\n        with:\n          name: engineering-browser-visual\n          path: \$\{\{ runner.temp \}\}\/engineering-browser-production\n          if-no-files-found: error\n          retention-days: 14/);
 assert.doesNotMatch(wf,/continue-on-error|passWithNoTests/);
 assert.match(ci,/engineering-browser:\n    needs: product-scope\n    if: github\.event_name != 'pull_request' && needs\.product-scope\.outputs\.browser == 'true'\n    uses: \.\/\.github\/workflows\/engineering-browser.yml/);
 const gate=ci.split('\n  required-quality:\n')[1];
 assert.match(gate,/BROWSER: \$\{\{ needs.engineering-browser.result \}\}/);
 assert.match(gate,/true:success\|false:skipped/);
});


test('required quality gate exercises compiled CLI through existing process integration tests',()=>{
 const ci=read('.github/workflows/ci.yml');
 const quality=ci.split('\n  quality-core:\n')[1].split('\n  quality-integration:')[0];
 assert.ok(quality.includes("pnpm --filter '@ocean/cli...' --filter 'gateway...' build"));
 assert.match(quality,/OCEAN_CLI_TEST_TARGET: dist\n\s+run: pnpm run ci:unit/);
 assert.ok(quality.indexOf("pnpm --filter '@ocean/cli...' --filter 'gateway...' build")<quality.indexOf('pnpm run ci:unit'));
});


test('required quality gate reuses native CLI product and release candidate checks',()=>{
 const ci=read('.github/workflows/ci.yml');
 const native=read('.github/workflows/cli-native-terminal.yml');
 assert.match(ci,/cli-native:\n    if: github\.event_name != 'pull_request'\n    uses: \.\/\.github\/workflows\/cli-native-terminal.yml/);
 assert.match(native,/workflow_call:/);
 assert.doesNotMatch(native,/^  pull_request:/m);
 assert.match(native,/matrix:\n        os: \[ubuntu-24\.04, macos-15\]/);
 for(const script of ['packageCli.mjs','verifyPortableCli.mjs','verifyCliLifecycle.py']) assert.ok(native.includes(script));
 assert.match(ci,/CLI_NATIVE: \$\{\{ needs.cli-native.result \}\}/);
 assert.match(ci,/QUALITY_INTEGRATION QUALITY_PYTHON POSTGRES CLI_NATIVE; do/);
});


test('paid Eval starts independently of deterministic quality only when explicitly enabled for a same-repository ready PR',()=>{
 const ci=read('.github/workflows/ci.yml');
 const block=ci.split('\n  real-model-eval:\n')[1].split(/\n  [\w-]+:/)[0];
 assert.match(ci,/types: \[opened, synchronize, reopened, ready_for_review\]/);
 assert.doesNotMatch(block,/^    needs:/m);
 assert.equal(block.match(/^    if: (.+)$/m)?.[1], "${{ !cancelled() && github.event_name == 'pull_request' && github.repository == 'PinkCar520/ocean' && github.event.pull_request.head.repo.full_name == github.repository && github.event.pull_request.base.ref == 'main' && github.event.pull_request.draft == false && vars.OCEAN_MODEL_EVAL_ENABLED == 'true' }}");
 assert.match(block,/uses: \.\/\.github\/workflows\/cli-agent-eval\.yml/);
 assert.equal(block.match(/^    secrets:\n((?: {6}[^\n]+\n)+)/m)?.[1], "      OCEAN_EVAL_API_KEY: ${{ secrets.OCEAN_EVAL_API_KEY }}\n");
 assert.doesNotMatch(block,/secrets: inherit|secrets\.(?!OCEAN_EVAL_API_KEY\b)/);
 const wf=read('.github/workflows/cli-agent-eval.yml');
 assert.match(wf,/group: ocean-real-eval-\$\{\{ github\.sha \}\}/);
 assert.match(wf,/cancel-in-progress: false/);
 assert.ok(wf.includes('agent-eval-$REVISION-$status'));
 assert.ok(wf.includes('steps.prior.outputs.skip'));
});

test('paid speech acceptance uses only a trusted same-repository PR and isolated credential step',()=>{
 const ci=read('.github/workflows/ci.yml');
 const block=id=>ci.split('\n  '+id+':\n')[1].split(/\n  [\w-]+:/)[0];
 const speech=block('real-speech-eval');
 assert.equal(speech.match(/^    if: (.+)$/m)?.[1],block('real-model-eval').match(/^    if: (.+)$/m)?.[1].replace("vars.OCEAN_MODEL_EVAL_ENABLED","vars.OCEAN_SPEECH_EVAL_ENABLED"));
 assert.doesNotMatch(speech,/^    needs:|continue-on-error|secrets: inherit/m);
 assert.match(speech,/persist-credentials: false/);
 assert.ok(speech.includes('test/speech.live.e2e-spec.ts'));
 assert.ok(speech.indexOf('pnpm install --frozen-lockfile')<speech.indexOf('secrets.ELEVENLABS_API_KEY'));
 assert.deepEqual([...speech.matchAll(/secrets\.([A-Z_]+)/g)].map(m=>m[1]),['ELEVENLABS_API_KEY']);
 assert.doesNotMatch(ci.split('\n  required-quality:\n')[1],/needs\.real-speech-eval/);
});

test('live embedding is explicitly enabled, trusted same-repository PR, isolated credential and separate gate',()=>{
 const ci=read('.github/workflows/ci.yml');
 const block=id=>ci.split('\n  '+id+':\n')[1].split(/\n  [\w-]+:/)[0];
 const embedding=block('real-embedding-eval');
 assert.equal(embedding.match(/^    if: (.+)$/m)?.[1],block('real-model-eval').match(/^    if: (.+)$/m)?.[1].replace("vars.OCEAN_MODEL_EVAL_ENABLED","vars.OCEAN_EMBEDDING_EVAL_ENABLED"));
 assert.match(embedding,/persist-credentials: false/);
 assert.deepEqual([...embedding.matchAll(/secrets\.([A-Z_]+)/g)].map(m=>m[1]),['OCEAN_EMBEDDING_EVAL_API_KEY']);
 assert.ok(embedding.indexOf('docker build -t ocean-inference-ci')<embedding.indexOf('secrets.OCEAN_EMBEDDING_EVAL_API_KEY'));
 assert.match(embedding,/verify-postgres.sh --embedding-live/);
 assert.doesNotMatch(ci.split('\n  required-quality:\n')[1],/needs\.real-embedding-eval/);
});

test('shared setup is one composite action and actions are SHA pinned',()=>{
 const action=read('.github/actions/setup-pnpm/action.yml');
 assert.match(action,/using: composite/);
 assert.match(action,/pnpm\/action-setup@[a-f0-9]{40} # v\d+(?:\.\d+)*/);
 assert.match(action,/actions\/setup-node@[a-f0-9]{40} # v\d+(?:\.\d+)*/);
 assert.match(action,/cache: pnpm/);
 assert.match(action,/cache-dependency-path: pnpm-lock.yaml/);
 assert.match(action,/pnpm install --frozen-lockfile/);
});
test('draft PRs skip the gate and ready_for_review re-triggers it',()=>{
 const ci=read('.github/workflows/ci.yml');
 assert.match(ci,/types: \[opened, synchronize, reopened, ready_for_review\]/);
 for(const job of ['quality-core','product-scope']){
  const block=ci.split('\n  '+job+':\n')[1].split(/\n  [\w-]+:/)[0];
  assert.ok(block.includes("github.event.pull_request.draft == false"),job);
 }
 // Heavy tier runs post-merge only; PRs get the light tier.
 for(const job of ['quality-integration','quality-python','postgres','cli-native']){
  const block=ci.split('\n  '+job+':\n')[1].split(/\n  [\w-]+:/)[0];
  assert.match(block,/^    if: github\.event_name != 'pull_request'$/m,job);
 }
 const gate=ci.split('\n  required-quality:\n')[1];
 assert.match(gate,/always\(\) && \(github\.event_name != 'pull_request' \|\| github\.event\.pull_request\.draft == false\)/);
});
