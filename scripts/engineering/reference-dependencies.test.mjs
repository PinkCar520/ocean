import test from 'node:test';
import assert from 'node:assert/strict';
import { auditReference } from './reference-dependencies.mjs';

test('resolves local extension aliases and reports explicit types separately',()=>{
  const root='restored-src/src/';
  const files={
    [root+'a.ts']:"import type { A } from './missing.js'; import { type B } from './missing.js'; import { C } from 'src/other.js'; import { x } from './present.js'; export type { D } from './missing.js'; type E = import('./missing.js').E; const f=()=>import('./late.js');",
    [root+'present.ts']:'export const x=1;',
    'migration/capabilities/reference-recovery/missing.ts':'export type A=string;',
  };
  const report=auditReference(Object.keys(files),p=>files[p]);
  assert.equal(report.sourceFiles,2);
  assert.equal(report.localEdges,7);
  const byPath=Object.fromEntries(report.missingModules.map(m=>[m.path,m]));
  assert.equal(byPath[root+'missing'].classification,'explicit-type-only');
  assert.equal(byPath[root+'missing'].importers.length,4);
  assert.equal(byPath[root+'missing'].distinctImporters,1);
  assert.deepEqual(byPath[root+'missing'].reconstruction,['migration/capabilities/reference-recovery/missing.ts']);
  assert.equal(byPath[root+'other'].classification,'runtime-or-unclassified');
  assert.equal(byPath[root+'late'].classification,'runtime-or-unclassified');
  assert.equal(report.parseDiagnostics.length,0);
});

test('does not mislabel a mixed import or mistake comments for dependencies',()=>{
  const root='restored-src/src/';
  const files={
    [root+'a.ts']:"// import X from './fake.js'\nimport { type A, B } from './mixed.js'; export * from './mixed.js'; import('./dynamic.js'); import(name); import './folder';",
    [root+'folder/index.ts']:'export {};',
  };
  const r=auditReference(Object.keys(files),p=>files[p]);
  assert.deepEqual(r.missingModules.map(m=>m.path),[root+'dynamic',root+'mixed']);
  assert.equal(r.missingModules[1].classification,'runtime-or-unclassified');
  assert.equal(r.computedImports.length,1);
});

test('recognizes promoted canonical declarations without hiding missing reference files',()=>{
  const files={
    'restored-src/src/Tool.ts':"import type { MessageIdentity } from './types/message.js'; import type { X } from './other.js';",
    'apps/cli/src/types/message.ts':'export type MessageIdentity={uuid:string};',
    'apps/cli/src/other.ts':'export type X=string;',
  };
  const report=auditReference(Object.keys(files),p=>files[p]);
  const byPath=Object.fromEntries(report.missingModules.map(m=>[m.path,m]));
  assert.deepEqual(byPath['restored-src/src/types/message'].reconstruction,['apps/cli/src/types/message.ts']);
  assert.deepEqual(byPath['restored-src/src/other'].reconstruction,[]);
  assert.equal(byPath['restored-src/src/types/message'].classification,'explicit-type-only');
});
