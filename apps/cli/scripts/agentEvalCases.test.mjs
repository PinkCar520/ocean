import { test } from 'vitest';
import assert from 'node:assert/strict';
import { cases, limits, prepareRequest, usageFromSse, taskProbes, verifyProbeResults, describeEvalFailure } from './agentEvalCases.mjs';
test('real-model evaluation tasks have independent oracles and fixed limits', () => {
  assert.equal(new Set(cases.map(c => c.id)).size, cases.length);
  assert.ok(cases.length >= 2);
  for (const c of cases) {
    const probes = taskProbes(c.id);
    assert.ok(probes.length >= 3);
    const actual = probes.map(p => ({ value: p.expected, after: p.input }));
    verifyProbeResults(probes, actual);
    assert.throws(() => verifyProbeResults(probes, 'OCEAN_ORACLE_PASS'));
    assert.throws(() => verifyProbeResults(probes, actual.slice(1)));
    assert.throws(() => verifyProbeResults(probes, [{ value: null, after: [] }, ...actual.slice(1)]));
  }
  const raw = JSON.stringify({ model: 'fixture', messages: [], stream: true, max_tokens: 90000, max_completion_tokens: 90000 });
  const body = prepareRequest(raw, 'fixture', 0);
  assert.equal(body.max_tokens, limits.outputTokens);
  assert.equal(body.max_completion_tokens, undefined);
  assert.equal(body.stream_options.include_usage, true);
  assert.throws(() => prepareRequest(raw, 'fixture', limits.requests));
  assert.throws(() => prepareRequest(raw, 'other', 0));
  assert.throws(() => prepareRequest('x'.repeat(limits.requestBytes + 1), 'fixture', 0));
  assert.deepEqual(usageFromSse('data: {"usage":{"prompt_tokens":12,"completion_tokens":3}}\n\ndata: [DONE]\n'), { input: 12, output: 3 });
  assert.equal(usageFromSse('data: [DONE]\n'), null);
});

test('Eval failure diagnostics distinguish every stage without leaking raw errors', () => {
  const stages = {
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
    oracle_snapshot: 'ORACLE_SNAPSHOT_FAILED',
    oracle_process: 'ORACLE_PROCESS_FAILED',
    oracle_output: 'ORACLE_OUTPUT_INVALID',
    oracle_verification: 'ORACLE_ASSERTION_FAILED',
  };
  const error = Object.assign(new Error('private-message'), { stdout: 'private-output', stderr: 'private-credential', code: 125, signal: 'SIGTERM', killed: true });
  for (const [stage, code] of Object.entries(stages)) {
    const result = describeEvalFailure(stage, error);
    assert.equal(result.code, code);
    assert.equal(result.stage, stage);
    assert.doesNotMatch(JSON.stringify(result), /private-/);
  }
  assert.deepEqual(describeEvalFailure('oracle_process', error), { stage: 'oracle_process', code: 'ORACLE_PROCESS_FAILED', exitCode: 125, signal: 'SIGTERM', killed: true });
  assert.deepEqual(describeEvalFailure('cli_process', { code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' }), { stage: 'cli_process', code: 'CLI_PROCESS_FAILED', outputLimitExceeded: true });
  assert.deepEqual(describeEvalFailure('private-stage', { code: 'private-code' }), { stage: 'unknown', code: 'UNKNOWN_EVAL_FAILURE' });
  assert.deepEqual(describeEvalFailure('__proto__', error), { stage: 'unknown', code: 'UNKNOWN_EVAL_FAILURE' });
  assert.deepEqual(describeEvalFailure('oracle_verification', error), { stage: 'oracle_verification', code: 'ORACLE_ASSERTION_FAILED' });
});
