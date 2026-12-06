// Host-only mandatory verification of the single Harbor offline harness.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { cases } from './agentEvalTask.mjs';
import { offlineCandidateSha256 } from './agentEvalOffline.mjs';

export function verifyHarborEvidence(report, identity) {
  assert.equal(report.harbor, '0.28.0');
  assert.equal(report.cleanupVerified, true);
  assert.equal(report.controlledEgressPositive, true);
  assert.match(report.revision, /^[a-f0-9]{40}$/);
  assert.match(report.entrySha256, /^[a-f0-9]{64}$/);
  assert.match(report.imageId, /^sha256:[a-f0-9]{64}$/);
  for (const k of ['revision','entrySha256','imageId']) assert.equal(report[k], identity[k]);
  assert.equal(report.trials.length, cases.length * 2);
  const checks = [];
  for (const negative of [false,true]) {
    const mode = negative ? 'offline-negative' : 'offline';
    for (const {id: task} of cases) {
      const trials = report.trials.filter(x=>x.task===task && x.negative===negative);
      assert.equal(trials.length,1);
      const [h] = trials, e = h.execution;
      const reward = negative ? 0 : 1;
      assert.equal(h.reward,reward);
      assert.equal(h.oracle.reward,reward);
      assert.equal(h.oracle.code,negative ? 'ORACLE_ASSERTION_FAILED' : 'ORACLE_PASS');
      const candidateSha256=offlineCandidateSha256(task,negative);
      assert.equal(h.oracle.candidateSha256,candidateSha256);
      assert.equal(e.candidateSha256,candidateSha256);
      assert.equal(e.entrySha256,identity.entrySha256);
      assert.equal(e.schemaVersion,1);
      assert.equal(e.taskId,task);
      assert.equal(e.mode,mode);
      assert.equal(e.usageKind,'synthetic');
      assert.equal(e.executionSucceeded,true);
      assert.equal(e.transport,'unix-socket');
      assert.equal(h.oracle.modelSocketAbsent,true);
      assert.equal(h.cleanupVerified,true);
      for (const field of ['nonRoot','runtimeReadOnly','oracleAbsent','dockerSocketAbsent','credentialsAbsent','loopbackReachable','egressDenied']) assert.equal(h.security[field],true);
      assert.deepEqual(e.workspaceEvidence,{checkpointCount:1});
      const expectedAccounting={requests:3,inputTokens:36,outputTokens:9,usageComplete:true,provider:{acceptedResponses:3,rejectedResponses:0,proxyErrors:0,lastRejectedStatus:null}};
      assert.deepEqual(h.hostAccounting,expectedAccounting);
      assert.deepEqual(Object.fromEntries(Object.keys(expectedAccounting).map(k=>[k,e[k]])),expectedAccounting);
      checks.push({task,mode,reward,candidateSha256,requests:e.requests,checkpointCount:1});
    }
  }
  const recovery=report.recoveryProbe, recovered=recovery.execution;
  const recoveryAccounting={requests:4,inputTokens:36,outputTokens:9,usageComplete:true,provider:{acceptedResponses:3,rejectedResponses:0,proxyErrors:1,lastRejectedStatus:null}};
  assert.equal(recovery.task,'bug-fix');
  assert.equal(recovery.negative,false);
  assert.equal(recovery.reward,1);
  assert.equal(recovery.strictProviderGateWouldReject,true);
  assert.equal(recovery.cleanupVerified,true);
  assert.deepEqual(recovery.oracle,{reward:1,code:'ORACLE_PASS',candidateSha256:offlineCandidateSha256('bug-fix',false),modelSocketAbsent:true});
  assert.equal(recovered.candidateSha256,recovery.oracle.candidateSha256);
  assert.equal(recovered.entrySha256,identity.entrySha256);
  assert.equal(recovered.schemaVersion,1);
  assert.equal(recovered.taskId,'bug-fix');
  assert.equal(recovered.mode,'offline-recovery');
  assert.equal(recovered.usageKind,'synthetic');
  assert.equal(recovered.executionSucceeded,true);
  assert.equal(recovered.transport,'unix-socket');
  assert.deepEqual(recovered.workspaceEvidence,{checkpointCount:1});
  for(const field of ['nonRoot','runtimeReadOnly','oracleAbsent','dockerSocketAbsent','credentialsAbsent','loopbackReachable','egressDenied']) assert.equal(recovery.security[field],true);
  assert.deepEqual(recovery.hostAccounting,{...recoveryAccounting,diagnostics:[{stage:'upstream_fetch',code:'UPSTREAM_TIMEOUT',attempt:1}]});
  assert.deepEqual(Object.fromEntries(Object.keys(recoveryAccounting).map(k=>[k,recovered[k]])),recoveryAccounting);
  const cancelled=report.cancellation;
  assert.equal(cancelled.task,'bug-fix');
  assert.equal(cancelled.usageKind,'synthetic');
  assert.equal(cancelled.exceptionType,'CancelledError');
  assert.equal(cancelled.rewardValid,false);
  for (const flag of ['activeRequestObserved','oracleAbsent','containerNetworkCleanup','hostSocketCleanup']) assert.equal(cancelled[flag],true);
  assert.equal(cancelled.hostAccounting.requests,1);
  assert.equal(cancelled.hostAccounting.inputTokens,0);
  assert.equal(cancelled.hostAccounting.outputTokens,0);
  assert.deepEqual(cancelled.hostAccounting.provider,{acceptedResponses:0,rejectedResponses:0,proxyErrors:0,lastRejectedStatus:null});
  assert.equal(cancelled.hostAccounting.diagnostics,undefined);
  const verifierCancelled=report.verifierCancellation;
  assert.equal(verifierCancelled.task,'bug-fix');
  assert.equal(verifierCancelled.usageKind,'synthetic');
  assert.equal(verifierCancelled.activeOracleObserved,true);
  assert.equal(verifierCancelled.exceptionType,'CancelledError');
  assert.equal(verifierCancelled.rewardValid,false);
  for (const flag of ['oracleAbsent','containerNetworkCleanup','hostSocketCleanup']) assert.equal(verifierCancelled[flag],true);
  assert.deepEqual(verifierCancelled.hostAccounting,{requests:3,inputTokens:36,outputTokens:9,usageComplete:true,provider:{acceptedResponses:3,rejectedResponses:0,proxyErrors:0,lastRejectedStatus:null}});
  assert.deepEqual(report.oracleAttribution,{unchanged:{reward:0,code:'ORACLE_CANDIDATE_UNCHANGED'},runtime:{reward:0,code:'ORACLE_CANDIDATE_RUNTIME_FAILED'},infrastructure:'ORACLE_INFRASTRUCTURE_FAILED',cleanupVerified:true});
  return {schemaVersion:1,recoveryProbe:recovery,cancellation:cancelled,verifierCancellation:verifierCancelled,oracleAttribution:report.oracleAttribution,revision:report.revision,entrySha256:report.entrySha256,oracleImage:report.imageId,harbor:report.harbor,usageKind:'synthetic',checks,passed:checks.length,total:cases.length*2};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [reportPath,out,...extra]=process.argv.slice(2);
  assert.ok(reportPath && out && !extra.length);
  const identity={
    revision:execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim(),
    entrySha256:createHash('sha256').update(readFileSync(new URL('../dist/index.js',import.meta.url))).digest('hex'),
    imageId:JSON.parse(execFileSync('docker',['image','inspect','node:24-bookworm-slim'],{encoding:'utf8'}))[0].Id,
  };
  const result=verifyHarborEvidence(JSON.parse(readFileSync(reportPath,'utf8')),identity);
  writeFileSync(out,JSON.stringify(result,null,2)+'\n');
  console.log('Harbor evidence: '+result.passed+'/'+result.total+' matched canonical fixture and independent Oracle');
  console.log('Harbor recovery evidence: 1/1; synthetic timeout, recovered CLI, independent Oracle, strict gate rejection');
}
