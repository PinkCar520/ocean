// Fixed original tasks; expected outputs remain in the evaluator process.
import { randomInt, createHash } from 'node:crypto';
import { lstat, readdir, readFile, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import assert from 'node:assert/strict';
export const cases = [
  {
    id: 'bug-fix',
    prompt: 'Fix the existing exported clamp(value, min, max) function in solution.cjs. It must return the input bounded inclusively by min and max. Preserve the CommonJS function export; edit only solution.cjs.',
    source: 'module.exports = (value, min, max) => Math.max(max, Math.min(min, value));\n',
  },
  {
    id: 'feature',
    prompt: 'Implement the exported groupBy(items, key) in solution.cjs. Return an object grouping items by String(item[key]), preserving item order in each group. Support arbitrary string keys including __proto__. Do not mutate inputs. Preserve the CommonJS function export; edit only solution.cjs.',
    source: 'module.exports = (items, key) => { throw new Error("not implemented"); };\n',
  },
];
export const limits = Object.freeze({ requests: 8, outputTokens: 2048, requestBytes: 128 * 1024, responseBytes: 2 * 1024 * 1024, milliseconds: 180000 });
export function prepareRequest(raw, model, used) {
  if (used >= limits.requests) throw Error('Request budget exceeded');
  if (Buffer.byteLength(raw) > limits.requestBytes) throw Error('Request too large');
  const body = JSON.parse(raw);
  if (!Array.isArray(body.messages) || body.model !== model || body.stream !== true) throw Error('Unexpected model request');
  delete body.max_completion_tokens;
  body.max_tokens = limits.outputTokens;
  body.stream_options = { include_usage: true };
  return body;
}
export function usageFromSse(text) {
  let usage;
  for (const line of text.split(/\r?\n/)) {
    if (!line.startsWith('data:') || line.slice(5).trim() === '[DONE]') continue;
    const value = JSON.parse(line.slice(5).trim());
    if (value.usage) usage = value.usage;
  }
  if (![usage?.prompt_tokens, usage?.completion_tokens].every(n => Number.isSafeInteger(n) && n >= 0)) return null;
  return { input: usage.prompt_tokens, output: usage.completion_tokens };
}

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
  oracle_snapshot: 'ORACLE_SNAPSHOT_FAILED',
  oracle_process: 'ORACLE_PROCESS_FAILED',
  oracle_output: 'ORACLE_OUTPUT_INVALID',
  oracle_verification: 'ORACLE_ASSERTION_FAILED',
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

const digestText = text => createHash('sha256').update(text).digest('hex');
const checkpointIdPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const shaPattern = /^[a-f0-9]{64}$/;

async function requirePrivateEntry(path, directory) {
  const info = await lstat(path);
  assert.ok(!info.isSymbolicLink() && (directory ? info.isDirectory() : info.isFile() && info.nlink === 1));
  if (process.platform !== 'win32') {
    assert.equal(info.mode & 0o077, 0);
    if (process.getuid) assert.equal(info.uid, process.getuid());
  }
  return info;
}

async function requireEntries(path, expected) {
  assert.deepEqual((await readdir(path)).sort(), [...expected].sort());
}

/** Validate the exact Host-owned checkpoint format; never ignore .ocean wholesale.
 * A valid directed trail must consume every record from original to final bytes.
 * No raw paths, file contents or checkpoint records enter the Eval report.
 */
export async function verifyEvalWorkspace(project, { sessionId, userId, source }) {
  assert.ok(typeof sessionId === 'string' && checkpointIdPattern.test(sessionId));
  assert.equal(userId, 'agent-eval');
  const root = await realpath(project);
  const candidate = join(root, 'solution.cjs');
  await requireEntries(root, ['solution.cjs', '.ocean']);
  const ocean = join(root, '.ocean');
  const checkpoints = join(ocean, 'checkpoints');
  const scope = digestText(JSON.stringify([userId, sessionId]));
  const journal = join(checkpoints, scope);
  for (const dir of [ocean, checkpoints, journal]) await requirePrivateEntry(dir, true);
  await requireEntries(ocean, ['checkpoints']);
  await requireEntries(checkpoints, [scope]);
  const names = await readdir(journal);
  assert.ok(names.length >= 1 && names.length <= 64);
  const graph = new Map();
  for (const name of names) {
    const id = name.slice(0, -5);
    assert.ok(name.endsWith('.json') && checkpointIdPattern.test(id));
    const file = join(journal, name);
    const info = await requirePrivateEntry(file, false);
    assert.ok(info.size <= 256 * 1024);
    const record = JSON.parse(await readFile(file, 'utf8'));
    assert.equal(record.version, 1);
    assert.equal(record.id, id);
    assert.equal(record.userId, userId);
    assert.equal(record.sessionId, sessionId);
    assert.equal(record.status, 'applied');
    assert.ok(Array.isArray(record.files) && record.files.length === 1);
    const entry = record.files[0];
    assert.equal(entry.path, candidate);
    assert.ok(typeof entry.before === 'string' && Buffer.byteLength(entry.before) <= 65536);
    assert.equal(entry.beforeHash, digestText(entry.before));
    assert.ok(typeof entry.after === 'string' && shaPattern.test(entry.after));
    const next = graph.get(entry.beforeHash) ?? [];
    next.push(entry.after);
    graph.set(entry.beforeHash, next);
  }
  // Hierholzer trail verification also handles repeated content hashes and no-op edits.
  // Check adjacency explicitly: disconnected or branching non-trails must fail.
  const start = digestText(source);
  const fileInfo = await lstat(candidate);
  assert.ok(fileInfo.isFile() && !fileInfo.isSymbolicLink() && fileInfo.nlink === 1 && fileInfo.size <= 65536);
  const final = digestText(await readFile(candidate, 'utf8'));
  const edges = new Map([...graph].map(([key, values]) => [key, [...values]]));
  const stack = [start], trail = [];
  while (stack.length) {
    const next = edges.get(stack.at(-1));
    if (next?.length) stack.push(next.pop());
    else trail.push(stack.pop());
  }
  trail.reverse();
  assert.equal(trail.length, names.length + 1);
  assert.equal(trail[0], start);
  assert.equal(trail.at(-1), final);
  for (let i = 1; i < trail.length; i++) {
    const next = graph.get(trail[i - 1]);
    const index = next?.indexOf(trail[i]) ?? -1;
    assert.ok(index >= 0);
    next.splice(index, 1);
  }
  assert.ok([...graph.values()].every(next => next.length === 0));
  return { checkpointCount: names.length };
}
