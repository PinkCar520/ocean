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
 const green={...Object.fromEntries(Object.keys(pairs).map(key=>[key,'success'])),WEBSITE_REQUIRED:'true',IOS_REQUIRED:'true'};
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
 for(const key of ['WEBSITE','IOS']){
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
 assert.match(ci,/PR_HEAD_SHA: \$\{\{ github.event.pull_request.head.sha \}\}/);
});
test('scope includes shared contracts, lockfiles, deleted or renamed paths and OLO',()=>{
 assert.deepEqual(affectedProducts(['docs/README.md']),{website:false,ios:false});
 for(const path of ['apps/web/a','packages/ui/a','packages/contracts/a','pnpm-workspace.yaml','pnpm-lock.yaml','.github/workflows/website.yml']){
  assert.deepEqual(affectedProducts([path]),{website:true,ios:false});
 }
 for(const path of ['products/olo/a','.github/workflows/olo-ios.yml']){
  assert.deepEqual(affectedProducts([path]),{website:false,ios:true});
 }
 assert.deepEqual(affectedProducts(['apps/web/a','products/olo/a']),{website:true,ios:true});
});
test('PR scope authenticates the checked-out merge and head and diffs its actual base without truncation',()=>{
 const sha='a'.repeat(40),newBase='b'.repeat(40),head='c'.repeat(40);
 const git=(command,args)=>{
  assert.equal(command,'git');
  if(args[0]==='rev-parse') {
   assert.deepEqual(args,['rev-parse','HEAD']);
   return sha+'\n';
  }
  if(args[0]==='show') {
   assert.deepEqual(args,['show','-s','--format=%P',sha]);
   return newBase+' '+head+'\n';
  }
  assert.deepEqual(args,['diff','--name-only','--no-renames','-z',newBase,sha,'--']);
  return Array.from({length:350},(_,i)=>'docs/'+i).concat(['products/olo/a','packages/contracts/line\nbreak']).join('\0')+'\0';
 };
 assert.deepEqual(determineScope('pull_request',sha,head,git),{website:true,ios:true});
 assert.throws(()=>determineScope('pull_request',sha,'d'.repeat(40),git),/does not match event head/);
 assert.throws(()=>determineScope('pull_request','d'.repeat(40),head,git),/does not match event merge commit/);
 assert.throws(()=>determineScope('pull_request',sha,head,(cmd,args)=>args[0]==='show'?head+'\n':git(cmd,args)),/two-parent merge/);
 assert.throws(()=>determineScope('pull_request',sha,'',git),/Missing/);
 assert.deepEqual(determineScope('push',sha,null,()=>{throw Error('unexpected git')}),{website:false,ios:false});
});
