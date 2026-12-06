// Host-only comparison of actual original and Harbor offline reports.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
const sha = /^[a-f0-9]{64}$/;
const tasks = ['bug-fix', 'feature'];
export function compareRunners(good, bad, harbor) {
  assert.equal(harbor.harbor, '0.28.0');
  assert.equal(harbor.cleanupVerified, true);
  assert.equal(harbor.controlledEgressPositive, true);
  assert.match(harbor.revision, /^[a-f0-9]{40}$/);
  assert.match(harbor.entrySha256, sha);
  assert.match(harbor.imageId, /^sha256:[a-f0-9]{64}$/);
  assert.equal(harbor.trials.length, 4);
  const comparisons = [];
  for (const [report, negative] of [[good,false],[bad,true]]) {
    const mode = negative ? 'offline-negative' : 'offline';
    assert.equal(report.revision,harbor.revision);
    assert.equal(report.entrySha256,harbor.entrySha256);
    assert.equal(report.image,harbor.imageId);
    assert.equal(report.usageKind,'synthetic');
    assert.equal(report.mode,mode);
    assert.equal(report.total,2);
    assert.equal(report.passed,negative ? 0 : 2);
    assert.equal(report.results.length,2);
    for (const task of tasks) {
      const native = report.results.filter(x => x.id === task);
      const trial = harbor.trials.filter(x => x.task === task && x.negative === negative);
      assert.equal(native.length,1);
      assert.equal(trial.length,1);
      const [a] = native, [h] = trial;
      const e = h.execution;
      const reward = negative ? 0 : 1;
      assert.equal(a.passed,!negative);
      assert.equal(a.stage, negative ? 'oracle_verification' : 'complete');
      assert.equal(a.failure?.code, negative ? 'ORACLE_ASSERTION_FAILED' : undefined);
      assert.equal(h.reward,reward);
      assert.equal(h.oracle.reward,reward);
      assert.equal(h.oracle.code,negative ? 'ORACLE_ASSERTION_FAILED' : 'ORACLE_PASS');
      assert.match(a.candidateSha256,sha);
      assert.equal(a.candidateSha256,h.oracle.candidateSha256);
      assert.equal(a.candidateSha256,e.candidateSha256);
      assert.equal(e.entrySha256,harbor.entrySha256);
      assert.equal(e.taskId,task);
      assert.equal(e.mode,mode);
      assert.equal(e.usageKind,'synthetic');
      assert.equal(e.executionSucceeded,true);
      assert.equal(e.transport,'unix-socket');
      assert.equal(h.oracle.modelSocketAbsent,true);
      assert.deepEqual(h.hostAccounting,Object.fromEntries(['requests','inputTokens','outputTokens','usageComplete','provider'].map(k=>[k,e[k]])));
      assert.equal(h.cleanupVerified,true);
      for (const field of ['nonRoot','runtimeReadOnly','oracleAbsent','dockerSocketAbsent','credentialsAbsent','loopbackReachable','egressDenied']) assert.equal(h.security[field],true);
      assert.deepEqual(a.workspaceEvidence,{checkpointCount:1});
      assert.deepEqual(a.workspaceEvidence,e.workspaceEvidence);
      assert.deepEqual(a.provider,e.provider);
      for (const field of ['requests','inputTokens','outputTokens','usageComplete']) assert.equal(a[field],e[field]);
      assert.equal(a.requests,3);
      assert.equal(a.usageComplete,true);
      assert.equal(a.provider.acceptedResponses,3);
      assert.equal(a.provider.proxyErrors,0);
      comparisons.push({task,mode,reward,candidateSha256:a.candidateSha256,requests:a.requests,checkpointCount:1});
    }
  }
  return {schemaVersion:1,revision:harbor.revision,entrySha256:harbor.entrySha256,oracleImage:harbor.imageId,harbor:harbor.harbor,usageKind:'synthetic',comparisons,passed:4,total:4};
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [good,bad,harbor,out] = process.argv.slice(2);
  const read = path => JSON.parse(readFileSync(path,'utf8'));
  const result = compareRunners(read(good),read(bad),read(harbor));
  writeFileSync(out,JSON.stringify(result,null,2)+'\n');
  console.log('Runner parity: 4/4 matched actual execution and Oracle evidence');
}
