import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {affectedProducts,determineScope} from './product-scope.mjs';
const read=p=>readFileSync(new URL('../../'+p,import.meta.url),'utf8');
test('shared quality workflow invokes all engineering checks as reusable jobs',()=>{
 const ci=read('.github/workflows/ci.yml');
 assert.match(ci,/workflow_call:/);
 for(const n of ['analysis','codemod','verification','browser']){
  assert.ok(ci.includes('uses: ./.github/workflows/engineering-'+n+'.yml'));
  const wf=read('.github/workflows/engineering-'+n+'.yml');
  assert.match(wf,/on:\s*\n\s+workflow_call:/);
  assert.doesNotMatch(wf,/continue-on-error|passWithNoTests|\|\| true/);
 }
 assert.ok(ci.includes('pnpm run audit:governance'));
 assert.ok(ci.includes('pnpm run audit:source'));
 const deploy=read('.github/workflows/deploy.yml');
 assert.match(deploy,/quality:\s*\n\s+uses: \.\/\.github\/workflows\/ci.yml/);
});
test('scheduled maintenance is read-only and reuses analysis workflow',()=>{
 const wf=read('.github/workflows/engineering-maintenance.yml');
 assert.match(wf,/schedule:/);
 assert.match(wf,/contents: read/);
 assert.match(wf,/uses: \.\/\.github\/workflows\/engineering-analysis.yml/);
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
 assert.match(gate,/if: \$\{\{ always\(\) \}\}/);
 assert.match(gate,/needs: \[quality, engineering-analysis, engineering-codemod, workspace-verification, engineering-browser, product-scope, website, olo-ios\]/);
 assert.match(gate,/permissions: \{\}/);
 assert.doesNotMatch(gate,/continue-on-error|actions\/checkout/);
 const pairs={QUALITY:'quality',ANALYSIS:'engineering-analysis',CODEMOD:'engineering-codemod',WORKSPACE:'workspace-verification',BROWSER:'engineering-browser',SCOPE:'product-scope',WEBSITE:'website',IOS:'olo-ios'};
 for(const [key,job] of Object.entries(pairs)){
  assert.ok(gate.includes(key+': $'+'{{ needs.'+job+'.result }}'));
 }
 const script=gate.split('        run: |\n')[1].split('\n').map(line=>line.replace(/^ {10}/,'')).join('\n');
 const green={...Object.fromEntries(Object.keys(pairs).map(key=>[key,'success'])),BROWSER_REQUIRED:'true',WEBSITE_REQUIRED:'true',IOS_REQUIRED:'true'};
 const run=env=>spawnSync('bash',['-c',script],{env:{PATH:process.env.PATH,...env},encoding:'utf8'});
 assert.equal(run(green).status,0);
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
  assert.ok(block.includes("if: needs.product-scope.outputs."+out+" == 'true'"));
  assert.ok(block.includes('uses: ./.github/workflows/'+file+'.yml'));
 }
 assert.match(ci,/fetch-depth: 2/);
 assert.match(ci,/PR_BASE_SHA: \$\{\{ github.event.pull_request.base.sha \}\}/);
});
test('scope includes shared contracts, lockfiles, deleted or renamed paths and OLO',()=>{
 assert.deepEqual(affectedProducts(['docs/README.md']),{website:false,ios:false,browser:true});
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
 assert.deepEqual(determineScope('push',sha,null,()=>{throw Error('unexpected git')}),{website:false,ios:false,browser:true});
});

test('browser is skipped only for audited CLI visual surfaces',()=>{
 const safe=['apps/cli/src/ui/status-bar.tsx','apps/cli/src/ui/design/tokens.ts','apps/cli/docs/design-system.md'];
 assert.equal(affectedProducts(safe).browser,false);
 for(const path of ['apps/cli/src/llm/chat.ts','apps/cli/src/ui/new-component.tsx','packages/core/a','packages/ui/a','apps/gateway/a','apps/web/a','apps/desktop/a','pnpm-lock.yaml','.github/workflows/ci.yml','scripts/engineering/product-scope.mjs','unknown']) {
  assert.equal(affectedProducts([...safe,path]).browser,true,path);
 }
 assert.equal(affectedProducts([]).browser,true);
 const ci=read('.github/workflows/ci.yml');
 assert.match(ci,/engineering-browser:\n    needs: product-scope\n    if: needs\.product-scope\.outputs\.browser == 'true'/);
 assert.match(ci,/browser: \$\{\{ steps\.scope\.outputs\.browser \}\}/);
});

test('browser cache stays on Node 24 action and locked platform key',()=>{
 const wf=read('.github/workflows/engineering-browser.yml');
 assert.match(wf,/runs-on: ubuntu-24\.04/);
 assert.match(wf,/uses: actions\/cache@v5/);
 assert.ok(wf.includes('~/.cache/ms-playwright'));
 assert.ok(wf.includes('~/.cache/electron'));
 assert.ok(wf.includes("hashFiles('pnpm-lock.yaml')"));
 assert.match(wf,/pnpm exec playwright install --with-deps chromium/);
});

test('source intelligence is validated locally; evidence publication is nonblocking and no same-job download is required',()=>{
 const ci=read('.github/workflows/ci.yml');
 const quality=ci.split('\n  quality:\n')[1].split('\n  engineering-analysis:')[0];
 assert.match(quality,/name: Generate tracked source intelligence/);
 assert.match(quality,/name: Audit shared UI primitive candidates/);
 assert.match(quality,/name: Validate local source intelligence evidence/);
 assert.ok(quality.includes('JSON.parse'));
 assert.ok(quality.includes('$RUNNER_TEMP/source-intelligence.json'));
 assert.ok(quality.includes('$RUNNER_TEMP/ui-primitive-audit.json'));
 assert.match(quality,/name: Publish source intelligence evidence\n        continue-on-error: true\n        uses: actions\/upload-artifact@v6/);
 assert.doesNotMatch(quality,/download-artifact|artifact-roundtrip|ARTIFACT_ID|actions: read/);
 assert.equal((quality.match(/continue-on-error:/g)||[]).length,1);
 assert.match(quality,/pnpm run ci:typecheck/);
 assert.match(quality,/pnpm run ci:unit/);
 assert.match(quality,/pnpm run ci:e2e/);
 assert.match(quality,/pnpm run ci:faults/);
 assert.match(quality,/bash apps\/gateway\/scripts\/verify-postgres.sh/);
});
