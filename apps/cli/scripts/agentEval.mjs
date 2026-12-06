import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, lstat, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { cases, limits, taskProbes, verifyProbeResults, describeEvalFailure } from './agentEvalCases.mjs';

import { offlineModel } from './agentEvalOffline.mjs';
import { executeEvalTask, cleanEvalEnv } from './agentEvalExecution.mjs';

const exec = promisify(execFile);
const entry = fileURLToPath(new URL('../dist/index.js', import.meta.url));
const output = resolve(process.argv[2] ?? 'agent-eval.json');
const mode = process.argv[3] ?? 'real';
if (!['real', '--offline', '--offline-negative'].includes(mode) || process.argv.length > 4) throw Error('Invalid evaluation mode');
const offline = mode !== 'real';
const key = offline ? undefined : process.env.OCEAN_EVAL_API_KEY;
const model = offline ? offlineModel : process.env.OCEAN_EVAL_MODEL;
const baseUrl = offline ? undefined : process.env.OCEAN_EVAL_BASE_URL;
const image = 'node:24-bookworm-slim';
const cleanEnv = cleanEvalEnv;

async function failInitialization(stage, issues, revision = null) {
  // Only fixed diagnostic codes are persisted: never raw environment values or exceptions.
  await writeFile(output, JSON.stringify({
    revision, status: 'failed', stage, issues, limits,
    passed: 0, total: cases.length, results: [],
  }, null, 2) + '\n');
  console.error('Real-model evaluation blocked at ' + stage + ': ' + issues.join(', '));
  process.exit(1);
}

const issues = [];
if (!offline && !key?.trim()) issues.push('MISSING_OCEAN_EVAL_API_KEY');
if (!model?.trim()) issues.push('MISSING_OCEAN_EVAL_MODEL');
if (!offline && !baseUrl?.trim()) issues.push('MISSING_OCEAN_EVAL_BASE_URL');
let endpoint;
if (baseUrl?.trim()) {
  try {
    endpoint = new URL(baseUrl);
    if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password || endpoint.search || endpoint.hash)
      issues.push('INVALID_OCEAN_EVAL_BASE_URL');
  } catch {
    issues.push('INVALID_OCEAN_EVAL_BASE_URL');
  }
}
if (issues.length) await failInitialization('configuration', issues, process.env.GITHUB_SHA ?? null);
const upstream = offline ? undefined : endpoint.href.replace(/\/$/, '') + '/chat/completions';
let revision, imageInfo;
try {
  revision = (await exec('git', ['rev-parse', 'HEAD'], { env: cleanEnv })).stdout.trim();
} catch {
  await failInitialization('setup', ['REVISION_UNAVAILABLE'], process.env.GITHUB_SHA ?? null);
}
try {
  imageInfo = JSON.parse((await exec('docker', ['image', 'inspect', image], { env: cleanEnv })).stdout)[0];
  if (!imageInfo?.Id) throw Error('Missing image ID');
} catch {
  await failInitialization('setup', ['ORACLE_IMAGE_UNAVAILABLE'], revision);
}
const results = [];
for (const task of cases) {
  const started = performance.now();
  const root = await mkdtemp(join(tmpdir(), 'ocean-agent-eval-'));
  const home = join(root, 'home'), project = join(root, 'project'), probeDir = join(root, 'probe');
  const stats = { requests: 0, inputTokens: 0, outputTokens: 0, usageComplete: true };
  let passed = false, reason = 'evaluation failed', name;
  let stage = 'workspace_setup', failure, workspaceEvidence;
  const provider = { acceptedResponses: 0, rejectedResponses: 0, proxyErrors: 0, lastRejectedStatus: null };
  try {
    for (const dir of [home, project, probeDir]) await mkdir(dir, { mode: 0o755 });
    await writeFile(join(project, 'solution.cjs'), task.source);
    workspaceEvidence = await executeEvalTask({ task, project, home, entry, mode, model, key, upstream,
      stats, provider, onStage: value => { stage = value; } });
    const candidate = join(project, 'solution.cjs');
    stage = 'candidate_file';
    const stat = await lstat(candidate);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 65536) throw Error('Invalid candidate file');
    stage = 'candidate_change';
    if (await readFile(candidate, 'utf8') === task.source) throw Error('No valid source change');
    stage = 'oracle_snapshot';
    // Snapshot only the validated regular file into a fresh read-only mount;
    // expected outputs never enter the candidate container or workspace.
    const probes = taskProbes(task.id);
    await writeFile(join(probeDir, 'solution.cjs'), await readFile(candidate), { mode: 0o644 });
    await writeFile(join(probeDir, 'inputs.json'), JSON.stringify(probes.map(p => p.input)), { mode: 0o644 });
    await writeFile(join(probeDir, 'invoke.cjs'), [
      "const inputs = require('./inputs.json');",
      "const f = require('./solution.cjs');",
      "const actual = inputs.map(input => ({ value: f(...input), after: input }));",
      "process.stdout.write(JSON.stringify(actual));",
    ].join('\n'), { mode: 0o644 });
    name = 'ocean-eval-' + randomUUID();
    stage = 'oracle_process';
    const check = await exec('docker', ['run', '--rm', '--name', name, '--network', 'none', '--read-only',
      '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--pids-limit', '64', '--memory', '128m', '--cpus', '1',
      '--user', '65534:65534', '--mount', 'type=bind,source=' + probeDir + ',target=/probe,readonly', imageInfo.Id,
      'node', '/probe/invoke.cjs'], { env: cleanEnv, timeout: 15000, maxBuffer: 65536 });
    stage = 'oracle_output';
    const actual = JSON.parse(check.stdout);
    stage = 'oracle_verification';
    verifyProbeResults(probes, actual);
    stage = 'complete';
    passed = true; reason = 'independent oracle passed';
  } catch (error) {
    // Only fixed codes and bounded numeric process metadata; never persist raw exceptions.
    failure = describeEvalFailure(stage, error);
    reason = failure.code;
  } finally {
    if (name) await exec('docker', ['rm', '-f', name], { env: cleanEnv, timeout: 10000 }).catch(() => {});
    await rm(root, { recursive: true, force: true });
    results.push({ id: task.id, passed, reason, stage, ...(failure ? { failure } : {}), ...(workspaceEvidence ? { workspaceEvidence } : {}), provider, elapsedMs: Math.round(performance.now() - started), ...stats });
    console.log(task.id + ': ' + (passed ? 'PASS' : 'FAIL [' + failure.code + ']'));
  }
}
const report = { revision, model, ...(offline ? { mode: mode.slice(2), usageKind: 'synthetic' } : {}), image: imageInfo.Id, limits, passed: results.filter(x => x.passed).length, total: results.length, results };
await writeFile(output, JSON.stringify(report, null, 2) + '\n');
if (report.passed !== report.total) process.exitCode = 1;
