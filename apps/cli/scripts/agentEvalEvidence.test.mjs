import { test } from 'vitest';
import assert from 'node:assert/strict';
import { verifyHarborEvidence } from './agentEvalEvidence.mjs';
import { offlineCandidateSha256 } from './agentEvalOffline.mjs';
const identity={revision:'a'.repeat(40),entrySha256:'b'.repeat(64),imageId:'sha256:'+'c'.repeat(64)};
function fixture() {
  const report={...identity,harbor:'0.28.0',cleanupVerified:true,controlledEgressPositive:true,trials:[],cancellation:{task:'bug-fix',usageKind:'synthetic',activeRequestObserved:true,exceptionType:'CancelledError',rewardValid:false,oracleAbsent:true,containerNetworkCleanup:true,hostSocketCleanup:true,hostAccounting:{requests:1,inputTokens:0,outputTokens:0,usageComplete:true,provider:{acceptedResponses:0,rejectedResponses:0,proxyErrors:0,lastRejectedStatus:null}}}};
  report.verifierCancellation={...structuredClone(report.cancellation),activeOracleObserved:true,hostAccounting:{requests:3,inputTokens:36,outputTokens:9,usageComplete:true,provider:{acceptedResponses:3,rejectedResponses:0,proxyErrors:0,lastRejectedStatus:null}}};
  delete report.verifierCancellation.activeRequestObserved;
  report.oracleAttribution={unchanged:{reward:0,code:'ORACLE_CANDIDATE_UNCHANGED'},runtime:{reward:0,code:'ORACLE_CANDIDATE_RUNTIME_FAILED'},infrastructure:'ORACLE_INFRASTRUCTURE_FAILED',cleanupVerified:true};
  for(const negative of [false,true]) for(const task of ['bug-fix','feature']) {
    const candidateSha256=offlineCandidateSha256(task,negative), reward=negative?0:1;
    const hostAccounting={requests:3,inputTokens:36,outputTokens:9,usageComplete:true,provider:{acceptedResponses:3,rejectedResponses:0,proxyErrors:0,lastRejectedStatus:null}};
    report.trials.push({task,negative,reward,cleanupVerified:true,oracle:{reward,code:negative?'ORACLE_ASSERTION_FAILED':'ORACLE_PASS',candidateSha256,modelSocketAbsent:true},hostAccounting,security:Object.fromEntries(['nonRoot','runtimeReadOnly','oracleAbsent','dockerSocketAbsent','credentialsAbsent','loopbackReachable','egressDenied'].map(x=>[x,true])),execution:{...structuredClone(hostAccounting),schemaVersion:1,candidateSha256,workspaceEvidence:{checkpointCount:1},taskId:task,mode:negative?'offline-negative':'offline',entrySha256:identity.entrySha256,usageKind:'synthetic',executionSucceeded:true,transport:'unix-socket'}});
  }
  report.recoveryProbe=structuredClone(report.trials.find(x=>x.task==='bug-fix'&&!x.negative));
  const recovery=report.recoveryProbe;
  recovery.strictProviderGateWouldReject=true;
  recovery.hostAccounting.requests=4;
  recovery.hostAccounting.provider.proxyErrors=1;
  recovery.hostAccounting.diagnostics=[{stage:'upstream_fetch',code:'UPSTREAM_TIMEOUT',attempt:1}];
  recovery.execution.requests=4;
  recovery.execution.provider.proxyErrors=1;
  recovery.execution.mode='offline-recovery';
  return report;
}
test('requires every canonical positive and negative Harbor trial',()=>assert.equal(verifyHarborEvidence(fixture(),identity).passed,4));
for (const [label,mutate] of [
  ['wrong revision',f=>f.revision='f'.repeat(40)],
  ['wrong CLI digest',f=>f.entrySha256='f'.repeat(64)],
  ['wrong image ID',f=>f.imageId='sha256:'+'f'.repeat(64)],
  ['wrong candidate',f=>f.trials[0].oracle.candidateSha256='f'.repeat(64)],
  ['both candidate digests forged',f=>{f.trials[0].oracle.candidateSha256='f'.repeat(64);f.trials[0].execution.candidateSha256='f'.repeat(64)}],
  ['infrastructure failure',f=>f.trials[2].oracle.code='ORACLE_PROCESS_FAILED'],
  ['missing trial',f=>f.trials.pop()],
  ['duplicate trial',f=>f.trials[1]=structuredClone(f.trials[0])],
  ['egress',f=>f.trials[0].security.egressDenied=false],
  ['usage mismatch',f=>f.trials[0].execution.inputTokens++],
  ['host accounting',f=>f.trials[0].hostAccounting.requests++],
  ['missing recovery',f=>delete f.recoveryProbe],
  ['recovery wrong diagnostic',f=>f.recoveryProbe.hostAccounting.diagnostics[0].attempt=2],
  ['recovery bad candidate',f=>f.recoveryProbe.execution.candidateSha256='0'.repeat(64)],
  ['recovery strict gate bypass',f=>f.recoveryProbe.strictProviderGateWouldReject=false],
  ['both usage counters forged',f=>{f.trials[0].hostAccounting.inputTokens++;f.trials[0].execution.inputTokens++}],
  ['missing socket transport',f=>delete f.trials[0].execution.transport],
  ['verifier socket exposed',f=>f.trials[0].oracle.modelSocketAbsent=false],
  ['resource cleanup',f=>f.cleanupVerified=false],
  ['missing cancellation',f=>delete f.cancellation],
  ['cancel before active request',f=>f.cancellation.activeRequestObserved=false],
  ['cancel graded',f=>f.cancellation.rewardValid=true],
  ['cancel socket leak',f=>f.cancellation.hostSocketCleanup=false],
  ['cancel container leak',f=>f.cancellation.containerNetworkCleanup=false],
  ['cancel request completed',f=>f.cancellation.hostAccounting.provider.acceptedResponses=1],
  ['missing verifier cancellation',f=>delete f.verifierCancellation],
  ['Oracle not active',f=>f.verifierCancellation.activeOracleObserved=false],
  ['verifier cancelled but graded',f=>f.verifierCancellation.rewardValid=true],
  ['verifier cleanup leak',f=>f.verifierCancellation.containerNetworkCleanup=false],
  ['runtime error attributed to infrastructure',f=>f.oracleAttribution.runtime.code='ORACLE_INFRASTRUCTURE_FAILED'],
  ['infrastructure incorrectly graded',f=>f.oracleAttribution.infrastructure='ORACLE_ASSERTION_FAILED'],
]) test('rejects '+label,()=>{const f=fixture();mutate(f);assert.throws(()=>verifyHarborEvidence(f,identity));});
