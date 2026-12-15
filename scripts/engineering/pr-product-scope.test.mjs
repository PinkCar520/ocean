import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, mkdirSync, rmSync, writeFileSync} from 'node:fs';
import {join, dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {determineVerifiedScope} from './pr-product-scope.mjs';

test('uses the actual merge base and keeps the Browser gate for Core changes', t => {
 const cwd = mkdtempSync(join(tmpdir(), 'ocean-pr-scope-'));
 t.after(() => rmSync(cwd, {recursive:true, force:true}));
 const git = (exe, args, options = {}) => execFileSync(exe, args, {cwd, stdio:'pipe', ...options});
 const cmd = (...args) => git('git',args,{encoding:'utf8'}).trim();
 const commit = (file, text) => {
  mkdirSync(dirname(join(cwd,file)), {recursive:true});
  writeFileSync(join(cwd,file), text);
  cmd('add','--',file);
  cmd('commit','-qm',text);
  return cmd('rev-parse','HEAD');
 };
 cmd('init','-q','-b','main');
 cmd('config','user.name','Scope Test');
 cmd('config','user.email','scope@example.invalid');
 const staleBase = commit('README.md','common');
 cmd('switch','-qc','pr');
 const head = commit('apps/cli/src/llm/core.ts','PR Core');
 cmd('switch','-q','main');
 const actualBase = commit('apps/web/main.ts','updated main');
 assert.notEqual(staleBase,actualBase);
 cmd('merge','--no-ff','-qm','Synthetic PR','pr');
 const merge = cmd('rev-parse','HEAD');
 assert.deepEqual(determineVerifiedScope('pull_request',merge,head,git),
  {website:false,ios:false,browser:true});
 assert.throws(()=>determineVerifiedScope('pull_request',merge,staleBase,git), /event head/);
 assert.throws(()=>determineVerifiedScope('pull_request',head,head,git), /two-parent/);
 assert.throws(()=>determineVerifiedScope('pull_request',merge,'',git), /Missing/);
 cmd('switch','--detach','-q',actualBase);
 assert.throws(()=>determineVerifiedScope('pull_request',merge,head,git), /checkout/);
 // Push without a usable `before` fails closed and runs every product.
 assert.deepEqual(determineVerifiedScope('push',undefined,undefined,()=>{throw Error('unexpected git')}),
  {website:true,ios:true,browser:true});
 // Push with before..sha diffs the merged range instead.
 cmd('switch','-qc','push-range',actualBase);
 const pushHead=commit('products/olo/push.ts','push iOS');
 assert.deepEqual(determineVerifiedScope('push',pushHead,undefined,git,actualBase),
  {website:false,ios:true,browser:true});
});
