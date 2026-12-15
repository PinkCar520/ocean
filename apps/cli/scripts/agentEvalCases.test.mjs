import { test } from 'vitest';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, writeFile, rm, realpath, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cases, limits, prepareRequest, usageFromSse, taskProbes, verifyProbeResults, describeEvalFailure, verifyEvalWorkspace } from './agentEvalCases.mjs';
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
    oracle_candidate_unchanged: 'ORACLE_CANDIDATE_UNCHANGED',
    oracle_candidate_runtime: 'ORACLE_CANDIDATE_RUNTIME_FAILED',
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

test('workspace verifier accepts only the current session checkpoint chain and rejects unrelated state', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ocean-eval-workspace-'));
  const home = await mkdtemp(join(tmpdir(), 'ocean-eval-history-'));
  const project = await realpath(root);
  const userId = 'agent-eval', sessionId = randomUUID(), source = 'original', middle = 'edited', final = 'final';
  const digest = value => createHash('sha256').update(value).digest('hex');
  const candidate = join(project, 'solution.cjs');
  const ocean = join(home, '.ocean'), history = join(ocean, 'checkpoints'), checkpoints = join(history, digest(project));
  const journal = join(checkpoints, digest(JSON.stringify([userId, sessionId])));
  const identity = { userId, sessionId, source, home };
  async function record(before, after, patch = {}) {
    const id = randomUUID(), path = join(journal, id + '.json');
    await writeFile(path, JSON.stringify({ version: 1, id, userId, sessionId, status: 'applied',
      files: [{ path: candidate, before, beforeHash: digest(before), after: digest(after) }], ...patch }), { mode: 0o600 });
    return path;
  }
  try {
    await writeFile(candidate, final);
    for (const dir of [ocean, history, checkpoints, journal]) await mkdir(dir, { mode: 0o700 });
    await record(middle, final);
    await record(source, middle);
    assert.deepEqual(await verifyEvalWorkspace(project, identity), { checkpointCount: 2 });
    for (const extra of [join(project, 'extra.txt'), join(project, '.ocean'), join(history, 'foreign'), join(checkpoints, 'foreign'), join(journal, 'unexpected.txt')]) {
      await writeFile(extra, 'unexpected');
      await assert.rejects(verifyEvalWorkspace(project, identity));
      await rm(extra);
    }
    for (const patch of [
      { sessionId: randomUUID() }, { userId: 'other-user' }, { status: 'prepared' },
      { files: [{ path: join(project, 'other.cjs'), before: source, beforeHash: digest(source), after: digest(final) }] },
      { files: [{ path: candidate, before: source, beforeHash: digest('tampered'), after: digest(final) }] },
    ]) {
      const extra = await record(source, final, patch);
      await assert.rejects(verifyEvalWorkspace(project, identity));
      await rm(extra);
    }
    const disconnected = await record('unrelated', 'unrelated-next');
    await assert.rejects(verifyEvalWorkspace(project, identity));
    await rm(disconnected);
    const branch = await record(source, 'wrong-branch');
    await assert.rejects(verifyEvalWorkspace(project, identity));
    await rm(branch);
    await writeFile(candidate, 'unrecorded change');
    await assert.rejects(verifyEvalWorkspace(project, identity));
    await writeFile(candidate, final);
    if (process.platform !== 'win32') {
      const link = join(journal, randomUUID() + '.json');
      await symlink(candidate, link);
      await assert.rejects(verifyEvalWorkspace(project, identity));
      await rm(link);
    }
    assert.deepEqual(await verifyEvalWorkspace(project, identity), { checkpointCount: 2 });
  } finally { await Promise.all([root, home].map(dir => rm(dir, { recursive: true, force: true }))); }
});

test('offline fixture is bounded, uses explicit tool receipts and cannot contact a provider', async () => {
  const { offlineModel, offlineResponse } = await import('./agentEvalOffline.mjs');
  for (const task of cases) {
    const body = { model: offlineModel, messages: [], tools: ['Read','Write'].map(name => ({ function: { name } })) };
    assert.equal(usageFromSse(offlineResponse(task, body, 0)).input, 12);
    const firstCall = sse => JSON.parse(sse.split('\n')[0].slice('data: '.length)).choices[0].delta.tool_calls[0].function;
    const read = firstCall(offlineResponse(task, body, 0));
    assert.equal(read.name, 'Read');
    assert.deepEqual(JSON.parse(read.arguments), { file_path: 'solution.cjs' });
    assert.throws(() => offlineResponse(task, body, 1));
    body.messages.push({role:'tool', tool_call_id:'offline-0', content:task.source});
    const positive = offlineResponse(task, body, 1), negative = offlineResponse(task, body, 1, true);
    assert.notEqual(positive, negative);
    for (const response of [positive, negative]) {
      const write = firstCall(response);
      assert.equal(write.name, 'Write');
      assert.equal(JSON.parse(write.arguments).path, 'solution.cjs');
    }
    body.messages.push({role:'tool', tool_call_id:'offline-1', content:{checkpointId:'fixture'}});
    assert.match(offlineResponse(task, body, 2), /OFFLINE_FIXTURE_COMPLETE/);
    assert.throws(() => offlineResponse(task, body, 3));
    assert.throws(() => offlineResponse(task, {...body,model:'external'}, 2));
    assert.throws(() => offlineResponse(task, {...body,messages:[...body.messages,{role:'tool',tool_call_id:'unexpected'}]}, 2));
  }
});
