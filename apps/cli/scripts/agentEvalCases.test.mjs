import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cases, limits, prepareRequest, usageFromSse } from './agentEvalCases.mjs';
test('real-model evaluation tasks have independent oracles and fixed limits', () => {
  assert.equal(new Set(cases.map(c => c.id)).size, cases.length);
  assert.ok(cases.length >= 2);
  for (const c of cases) assert.ok(c.oracle.includes('OCEAN_ORACLE_PASS') && !c.source.includes(c.oracle));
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
