import { test } from 'vitest';
import assert from 'node:assert/strict';
import { compareRunners } from './agentEvalParity.mjs';
function fixtures() {
  const revision='a'.repeat(40), entrySha256='b'.repeat(64), imageId='sha256:'+'c'.repeat(64);
  const harbor={revision,entrySha256,imageId,harbor:'0.28.0',cleanupVerified:true,controlledEgressPositive:true,trials:[]};
  const reports=[false,true].map(negative=>{
    const mode=negative?'offline-negative':'offline';
    const results=['bug-fix','feature'].map((task,i)=>{
      const candidateSha256=(i===0?'d':'e').repeat(64);
      const shared={candidateSha256,requests:3,inputTokens:36,outputTokens:9,usageComplete:true,workspaceEvidence:{checkpointCount:1},provider:{acceptedResponses:3,rejectedResponses:0,proxyErrors:0,lastRejectedStatus:null}};
      harbor.trials.push({task,negative,reward:negative?0:1,cleanupVerified:true,oracle:{reward:negative?0:1,code:negative?'ORACLE_ASSERTION_FAILED':'ORACLE_PASS',candidateSha256,modelSocketAbsent:true},hostAccounting:Object.fromEntries(['requests','inputTokens','outputTokens','usageComplete','provider'].map(k=>[k,structuredClone(shared[k])])),security:Object.fromEntries(['nonRoot','runtimeReadOnly','oracleAbsent','dockerSocketAbsent','credentialsAbsent','loopbackReachable','egressDenied'].map(x=>[x,true])),execution:{...structuredClone(shared),taskId:task,mode,entrySha256,usageKind:'synthetic',executionSucceeded:true,transport:'unix-socket'}});
      return {id:task,passed:!negative,stage:negative?'oracle_verification':'complete',...(negative?{failure:{code:'ORACLE_ASSERTION_FAILED'}}:{}),...shared};
    });
    return {revision,entrySha256,image:imageId,usageKind:'synthetic',mode,total:2,passed:negative?0:2,results};
  });
  return [...reports,harbor];
}
test('requires all four actual outcomes and matching execution evidence',()=>assert.equal(compareRunners(...fixtures()).passed,4));
for(const [label, mutate] of [
  ['revision',f=>f[2].revision='f'.repeat(40)],
  ['candidate',f=>f[2].trials[0].oracle.candidateSha256='f'.repeat(64)],
  ['infrastructure failure',f=>f[1].results[0].failure.code='ORACLE_PROCESS_FAILED'],
  ['missing trial',f=>f[2].trials.pop()],
  ['egress',f=>f[2].trials[0].security.egressDenied=false],
  ['usage',f=>f[2].trials[0].execution.inputTokens++],
  ['host accounting',f=>f[2].trials[0].hostAccounting.requests++],
  ['missing socket transport',f=>delete f[2].trials[0].execution.transport],
  ['verifier socket exposed',f=>f[2].trials[0].oracle.modelSocketAbsent=false],
]) test('rejects '+label,()=>{const f=fixtures();mutate(f);assert.throws(()=>compareRunners(...f));});
