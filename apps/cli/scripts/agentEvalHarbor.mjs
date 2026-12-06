// Harbor execution-only entry. Never creates a reward or calls a paid provider.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, lstat, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cases } from './agentEvalTask.mjs';
import { offlineModel } from './agentEvalOffline.mjs';
import { executeEvalTask } from './agentEvalExecution.mjs';

const [mode, instruction, ...extra] = process.argv.slice(2);
let stage = 'preflight';
let home;
try {
  assert.equal(process.versions.node.split('.')[0], '24');
  assert.ok(['--offline', '--offline-negative'].includes(mode) && extra.length === 0);
  const task = cases.find(c => c.prompt === instruction?.trim());
  assert.ok(task, 'Unknown fixed task');
  const project = await realpath('/app');
  const candidate = join(project, 'solution.cjs');
  const info = await lstat(candidate);
  assert.ok(info.isFile() && !info.isSymbolicLink() && info.nlink === 1 && info.size <= 65536);
  assert.equal(await readFile(candidate, 'utf8'), task.source);
  const entry = fileURLToPath(new URL('../dist/index.js', import.meta.url));
  const entrySha256 = createHash('sha256').update(await readFile(entry)).digest('hex');
  home = await mkdtemp(join(tmpdir(), 'ocean-harbor-home-'));
  const stats = { requests: 0, inputTokens: 0, outputTokens: 0, usageComplete: true };
  const provider = { acceptedResponses: 0, rejectedResponses: 0, proxyErrors: 0, lastRejectedStatus: null };
  const workspaceEvidence = await executeEvalTask({ task, project, home, entry, mode, model: offlineModel,
    stats, provider, onStage: value => { stage = value; } });
  assert.equal(workspaceEvidence.checkpointCount, 1);
  const result = { schemaVersion: 1, taskId: task.id, mode: mode.slice(2), executionSucceeded: true,
    usageKind: 'synthetic', entrySha256, candidateSha256: createHash('sha256').update(await readFile(candidate)).digest('hex'), workspaceEvidence, provider, ...stats };
  await rm(home, { recursive: true, force: true });
  home = undefined;
  process.stdout.write(JSON.stringify(result) + '\n');
} catch {
  // No exception text, secrets, prompts, candidate contents or self-assigned reward.
  console.error('Harbor agent execution failed at ' + stage);
  process.exitCode = 1;
} finally {
  if (home) await rm(home, { recursive: true, force: true });
}
