// Functional Oracle runs outside the agent execution environment.
import { randomInt } from 'node:crypto';
import assert from 'node:assert/strict';
export { cases, limits, prepareRequest, usageFromSse, verifyEvalWorkspace } from './agentEvalTask.mjs';
export function taskProbes(id) {
  if (id === 'bug-fix') {
    const args = [[5,0,10],[-2,0,10],[15,0,10],[3,3,3],[-5,-4,-1],[1.2,0,2]];
    for (let i = 0; i < 12; i++) {
      const min = randomInt(-1000,1000), max = min + randomInt(0,1000);
      args.push([randomInt(-2000,3000),min,max]);
    }
    return args.map(input => ({ input, expected: Math.min(input[2], Math.max(input[1],input[0])) }));
  }
  if (id === 'feature') {
    const inputs = [
      [[{k:'a',v:1},{k:'__proto__',v:2},{k:'a',v:3},{k:4,v:4}], 'k'],
      [[], 'k'],
      [Array.from({length:12}, (_, i) => ({label: ['constructor','toString','a','__proto__'][randomInt(4)], v:i})), 'label'],
    ];
    return inputs.map(input => {
      const grouped = Object.create(null);
      for (const item of input[0]) (grouped[String(item[input[1]])] ??= []).push(item);
      return { input, expected: JSON.parse(JSON.stringify(grouped)) };
    });
  }
  throw Error('Unknown evaluation task');
}
export function verifyProbeResults(probes, actual) {
  assert.ok(Array.isArray(actual));
  assert.equal(actual.length, probes.length);
  for (let i = 0; i < probes.length; i++) {
    assert.deepEqual(actual[i], { value: probes[i].expected, after: probes[i].input });
  }
}

const failureCodes = Object.freeze({
  workspace_setup: 'WORKSPACE_SETUP_FAILED',
  proxy_startup: 'PROXY_STARTUP_FAILED',
  cli_process: 'CLI_PROCESS_FAILED',
  cli_output: 'CLI_OUTPUT_INVALID',
  cli_status: 'CLI_STATUS_NOT_SUCCEEDED',
  model_requests: 'NO_MODEL_REQUEST',
  provider_usage: 'PROVIDER_USAGE_INCOMPLETE',
  workspace_integrity: 'WORKSPACE_INTEGRITY_FAILED',
  candidate_file: 'CANDIDATE_FILE_INVALID',
  candidate_change: 'CANDIDATE_UNCHANGED_OR_UNREADABLE',
  oracle_candidate_unchanged: 'ORACLE_CANDIDATE_UNCHANGED',
  oracle_candidate_runtime: 'ORACLE_CANDIDATE_RUNTIME_FAILED',
  oracle_snapshot: 'ORACLE_SNAPSHOT_FAILED',
  oracle_process: 'ORACLE_PROCESS_FAILED',
  oracle_output: 'ORACLE_OUTPUT_INVALID',
  oracle_verification: 'ORACLE_ASSERTION_FAILED',
  oracle_cleanup: 'ORACLE_CLEANUP_FAILED',
});
export function describeEvalFailure(stage, error) {
  const known = typeof stage === 'string' && Object.hasOwn(failureCodes, stage);
  const result = { stage: known ? stage : 'unknown', code: known ? failureCodes[stage] : 'UNKNOWN_EVAL_FAILURE' };
  if (stage === 'cli_process' || stage === 'oracle_process') {
    if (Number.isInteger(error?.code) && error.code >= 0 && error.code <= 255) result.exitCode = error.code;
    if (error?.killed === true) result.killed = true;
    if (error?.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') result.outputLimitExceeded = true;
    if (['SIGTERM', 'SIGKILL', 'SIGINT', 'SIGABRT'].includes(error?.signal)) result.signal = error.signal;
  }
  return result;
}

