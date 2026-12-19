// Agent-side task definitions and execution evidence; no functional Oracle.
import { createHash } from 'node:crypto';
import { lstat, readdir, readFile, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import assert from 'node:assert/strict';
export const offlineModel = 'ocean-eval-offline-fixture';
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
// Request budget covers main-model turns plus Auto classifier calls
// through the same relay; 8 was exhausted by correct-but-chatty runs
// (unknown-tool retries, re-reads) before the task could finish.
export const limits = Object.freeze({ requests: 16, outputTokens: 2048, requestBytes: 128 * 1024, responseBytes: 2 * 1024 * 1024, milliseconds: 180000 });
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
export async function verifyEvalWorkspace(project, { sessionId, userId, source, home }) {
  assert.ok(typeof sessionId === 'string' && checkpointIdPattern.test(sessionId));
  assert.equal(userId, 'agent-eval');
  const root = await realpath(project);
  const candidate = join(root, 'solution.cjs');
  // The CLI Host writes private history outside the candidate workspace.
  // Do not loosen the workspace oracle: reject *all* extra project entries.
  await requireEntries(root, ['solution.cjs']);
  assert.ok(typeof home === 'string' && home.length > 0);
  const ocean = join(await realpath(home), '.ocean');
  const history = join(ocean, 'checkpoints');
  const workspaceKey = digestText(root);
  const checkpoints = join(history, workspaceKey);
  const scope = digestText(JSON.stringify([userId, sessionId]));
  const journal = join(checkpoints, scope);
  for (const dir of [history, checkpoints, journal]) await requirePrivateEntry(dir, true);
  await requireEntries(history, [workspaceKey]);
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
