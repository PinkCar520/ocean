// Deterministic OpenAI-compatible model fixture. Not a model capability evaluation.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { offlineModel } from './agentEvalTask.mjs';
export { offlineModel };
const solutions = Object.freeze({
  'bug-fix': 'module.exports = (value, min, max) => Math.min(max, Math.max(min, value));\n',
  feature: 'module.exports = (items, key) => { const out = Object.create(null); for (const item of items) (out[String(item[key])] ??= []).push(item); return out; };\n',
});
const wrongSolutions = Object.freeze({
  'bug-fix': 'module.exports = () => 0;\n',
  feature: 'module.exports = () => ({});\n',
});
// Host-only expected deterministic bytes; not a grader and never packaged in Agent.
export function offlineCandidateSha256(taskId, negative) {
  assert.ok(Object.hasOwn(solutions, taskId) && typeof negative === 'boolean');
  return createHash('sha256').update((negative ? wrongSolutions : solutions)[taskId]).digest('hex');
}
export function offlineResponse(task, body, attempt, negative = false) {
  assert.ok(Object.hasOwn(solutions, task.id));
  assert.equal(body.model, offlineModel);
  assert.ok(Array.isArray(body.messages));
  assert.ok(Number.isInteger(attempt) && attempt >= 0 && attempt < 3);
  const receipts = body.messages.filter(m => m.role === 'tool');
  assert.equal(receipts.length, attempt);
  for (let i = 0; i < receipts.length; i++) assert.equal(receipts[i].tool_call_id, 'offline-' + i);
  if (attempt >= 1) assert.ok(JSON.stringify(receipts[0].content).includes(task.id === 'bug-fix' ? 'Math.max(max' : 'not implemented'));
  if (attempt >= 2) assert.ok(JSON.stringify(receipts[1].content).includes('checkpointId'));
  const tool = attempt === 0 ? { name: 'file_read', arguments: { path: 'solution.cjs' } }
    : attempt === 1 ? { name: 'file_write', arguments: { path: 'solution.cjs', content: (negative ? wrongSolutions : solutions)[task.id] } } : undefined;
  if (tool) assert.ok(body.tools?.some(t => t.function?.name === tool.name));
  const delta = tool
    ? { role: 'assistant', tool_calls: [{ index: 0, id: 'offline-' + attempt, type: 'function', function: { name: tool.name, arguments: JSON.stringify(tool.arguments) } }] }
    : { role: 'assistant', content: 'OFFLINE_FIXTURE_COMPLETE' };
  const chunk = (choices, extra = {}) => 'data: ' + JSON.stringify({ id: 'offline-fixture', object: 'chat.completion.chunk', created: 1, model: body.model, choices, ...extra }) + '\n\n';
  return chunk([{ index: 0, delta, finish_reason: null }])
    + chunk([{ index: 0, delta: {}, finish_reason: tool ? 'tool_calls' : 'stop' }])
    + chunk([], { usage: { prompt_tokens: 12, completion_tokens: 3, total_tokens: 15 } })
    + 'data: [DONE]\n\n';
}
