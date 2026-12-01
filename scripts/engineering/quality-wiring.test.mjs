import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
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
 assert.match(gate,/needs: \[quality, engineering-analysis, engineering-codemod, workspace-verification, engineering-browser\]/);
 assert.match(gate,/permissions: \{\}/);
 assert.doesNotMatch(gate,/continue-on-error|actions\/checkout/);
 const pairs={QUALITY:'quality',ANALYSIS:'engineering-analysis',CODEMOD:'engineering-codemod',WORKSPACE:'workspace-verification',BROWSER:'engineering-browser'};
 for(const [key,job] of Object.entries(pairs)){
  assert.ok(gate.includes(key+': $'+'{{ needs.'+job+'.result }}'));
 }
 const script=gate.split('        run: |\n')[1].split('\n').map(line=>line.replace(/^ {10}/,'')).join('\n');
 const green=Object.fromEntries(Object.keys(pairs).map(key=>[key,'success']));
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
});
