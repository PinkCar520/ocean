import assert from 'node:assert/strict';
import { spawn, execFile } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';

const profiles = {
  smoke: { workers: 3, turns: 4, pauseMs: 0, deadlineMs: 120000 },
  soak: { workers: 4, turns: 40, pauseMs: 3000, deadlineMs: 480000 },
};
const profile = process.argv[2] ?? 'smoke';
const config = profiles[profile];
if (!config || process.platform !== 'linux') throw Error('Use smoke or soak on Linux (RSS measured through /proc)');
const budgets = { startupMs: 10000, turnMs: 20000, peakRssMiB: 768 };
const entry = fileURLToPath(new URL('../dist/index.js', import.meta.url));
const root = await mkdtemp(join(tmpdir(), 'ocean-cli-reliability-'));
const home = join(root, 'home');
const exec = promisify(execFile);
const baseEnv = { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: home, USERPROFILE: home,
  LANG: 'C.UTF-8', NO_COLOR: '1', OCEAN_API_KEY: 'reliability-fixture', OCEAN_GATEWAY_URL: 'http://127.0.0.1:1',
  DEFAULT_AI_PROVIDER: 'local', LOCAL_API_KEY: 'fixture', LOCAL_MODEL: 'reliability-fixture' };
const seen = new Set();
const active = new Set();
const providerErrors = [];
let inFlight = 0, maxInFlight = 0;
const server = createServer(async (req, res) => {
  try {
    if (req.method !== 'POST' || req.url !== '/v1/chat/completions') { res.writeHead(404).end(); return; }
    let raw = '';
    for await (const chunk of req) {
      raw += chunk;
      if (Buffer.byteLength(raw) > 1024 * 1024) throw Error('Oversized model request');
    }
    const { messages, model } = JSON.parse(raw);
    const users = messages.filter(x => x.role === 'user').map(x => x.content);
    const last = users.at(-1);
    const match = /^RELIABILITY_(\d+)_(\d+)$/.exec(last);
    assert.ok(match, 'Unexpected user prompt');
    const worker = Number(match[1]), turn = Number(match[2]);
    assert.ok(worker < config.workers && turn < config.turns);
    assert.ok(users.every(u => typeof u === 'string' && u.startsWith('RELIABILITY_' + worker + '_')), 'Cross-session context leak');
    assert.ok(!seen.has(last), 'Unexpected duplicate provider call');
    seen.add(last);
    inFlight++;
    maxInFlight = Math.max(maxInFlight, inFlight);
    try {
      // A small deterministic overlap window, not external model latency.
      await delay(100);
      const chunk = (delta, finish_reason) => 'data: ' + JSON.stringify({
        id: 'reliability-fixture', object: 'chat.completion.chunk', created: 1, model,
        choices: [{ index: 0, delta, finish_reason }],
      }) + '\n\n';
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(chunk({ role: 'assistant', content: 'ACK_' + last }, null) + chunk({}, 'stop') + 'data: [DONE]\n\n');
    } finally { inFlight--; }
  } catch (e) {
    providerErrors.push(String(e));
    if (!res.headersSent) res.writeHead(500);
    res.end('Reliability fixture rejected request');
  }
});
function rss(pid) {
  try {
    const m = /^VmRSS:\s+(\d+)\s+kB/m.exec(readFileSync('/proc/' + pid + '/status', 'utf8'));
    return m ? Number(m[1]) / 1024 : null;
  } catch (e) { if (e.code === 'ENOENT' || e.code === 'ESRCH') return null; throw e; }
}
function percentile(values, p) {
  const sorted = [...values].sort((a,b) => a-b);
  return Math.round(sorted[Math.max(0, Math.ceil(sorted.length * p) - 1)]);
}
async function worker(id, env) {
  const workspace = join(root, 'project-' + id);
  await mkdir(workspace);
  const child = spawn(process.execPath, [entry, '-p', '--input-format', 'stream-json', '--output-format', 'stream-json',
    '--workspace', workspace, '--user', 'reliability-fixture', '--tools', '', '--setting-sources', '',
    '--model', 'reliability-fixture', '--max-turns', '2'], { cwd: workspace, env, stdio: ['pipe','pipe','pipe'] });
  active.add(child);
  let stderr = '', buffer = '', sessionId, pending, failure, peak = 0, samples = 0;
  const durations = [], memoryAtTurn = [];
  const sample = () => {
    const memory = rss(child.pid);
    if (memory !== null) { peak = Math.max(peak, memory); samples++; }
    return memory;
  };
  const sampler = setInterval(() => { try { sample(); } catch (e) { failure = e; child.kill('SIGKILL'); } }, 100);
  function reject(error) {
    failure = error;
    if (pending) pending.reject(error);
  }
  child.stderr.on('data', data => { stderr = (stderr + data).slice(-4096); });
  child.stdin.on('error', reject);
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', data => {
    try {
      buffer += data;
      assert.ok(buffer.length < 1024 * 1024, 'Oversized output event');
      let newline;
      while ((newline = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        if (!line.trim()) continue;
        const event = JSON.parse(line);
        if (event.type === 'text_delta') {
          assert.ok(pending && event.requestId === pending.id, 'Unexpected text event');
          pending.text += event.delta;
        }
        if (event.type === 'result') {
          assert.ok(pending && event.requestId === pending.id, 'Unexpected result event');
          pending.resolve(event);
        }
      }
    } catch (error) { reject(error); child.kill('SIGKILL'); }
  });
  const closed = new Promise(resolve => {
    child.on('error', reject);
    child.once('close', (code, signal) => {
      if (pending) reject(Error('CLI exited before result: ' + code + '/' + signal + ' ' + stderr));
      resolve({ code, signal });
    });
  });
  try {
    for (let n = 0; n < config.turns; n++) {
      if (failure) throw failure;
      const tag = 'RELIABILITY_' + id + '_' + n;
      const started = performance.now();
      let timer;
      try {
        const answer = new Promise((resolve, reject) => {
          pending = { id: tag, text: '', resolve, reject };
          timer = setTimeout(() => reject(Error('Turn exceeded deadline: ' + tag)), budgets.turnMs);
        });
        child.stdin.write(JSON.stringify({ type: 'user', id: tag, text: tag }) + '\n');
        const result = await answer;
        assert.equal(result.status, 'succeeded');
        assert.equal(pending.text, 'ACK_' + tag);
        assert.ok(result.sessionId);
        if (sessionId) assert.equal(result.sessionId, sessionId);
        sessionId = result.sessionId;
        durations.push(performance.now() - started);
        memoryAtTurn.push(sample());
      } finally { clearTimeout(timer); pending = undefined; }
      if (config.pauseMs && n < config.turns - 1) await delay(config.pauseMs);
    }
    child.stdin.end();
    const status = await closed;
    assert.equal(status.code, 0, stderr);
    assert.equal(status.signal, null);
    assert.ok(samples > 0 && peak > 0, 'No memory observations');
    assert.ok(peak <= budgets.peakRssMiB, 'RSS ceiling exceeded: ' + peak);
    assert.ok(durations.every(ms => ms <= budgets.turnMs));
    // Reopen the durable transcript through a fresh CLI process, including
    // JSONL head selection and integrity validation. Preserve every turn check.
    const history = await exec(process.execPath, [entry, 'sessions', 'history', sessionId, '--workspace', workspace],
      { cwd: workspace, env, timeout: budgets.startupMs, maxBuffer: 8 * 1024 * 1024 });
    const messages = JSON.parse(history.stdout);
    const userMessages = messages.filter(m => m.role === 'user').map(m => m.content);
    assert.deepEqual(userMessages, Array.from({ length: config.turns }, (_, n) => 'RELIABILITY_' + id + '_' + n));
    return { sessionId, durations, peakRssMiB: Math.round(peak), samples,
      firstTurnRssMiB: Math.round(memoryAtTurn[0] ?? 0), lastTurnRssMiB: Math.round(memoryAtTurn.at(-1) ?? 0) };
  } finally {
    clearInterval(sampler);
    child.kill('SIGKILL');
    await closed;
    active.delete(child);
  }
}
let deadline;
try {
  await mkdir(home);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const env = { ...baseEnv, LOCAL_BASE_URL: 'http://127.0.0.1:' + server.address().port + '/v1' };
  const startup = [];
  for (let i = 0; i < 5; i++) {
    const start = performance.now();
    const result = await exec(process.execPath, [entry, '--version'], { cwd: root, env, timeout: budgets.startupMs });
    assert.match(result.stdout.trim(), /^\d+\.\d+\.\d+$/);
    startup.push(performance.now() - start);
  }
  deadline = setTimeout(() => {
    for (const child of active) child.kill('SIGKILL');
  }, config.deadlineMs);
  const settled = await Promise.allSettled(Array.from({ length: config.workers }, (_, i) => worker(i, env)));
  const failures = settled.filter(x => x.status === 'rejected');
  if (failures.length) throw new AggregateError(failures.map(x => x.reason), 'CLI reliability failure');
  const workers = settled.map(x => x.value);
  assert.deepEqual(providerErrors, []);
  assert.equal(seen.size, config.workers * config.turns);
  assert.ok(maxInFlight >= 2, 'No overlapping model requests observed');
  assert.equal(new Set(workers.map(w => w.sessionId)).size, config.workers);
  const sessionFiles = (await readdir(join(home, '.ocean', 'sessions'))).filter(n => workers.some(w => n === w.sessionId + '.json'));
  assert.equal(sessionFiles.length, config.workers);
  assert.ok(startup.every(ms => ms <= budgets.startupMs));
  assert.equal(active.size, 0);
  const turns = workers.flatMap(w => w.durations);
  console.log(JSON.stringify({ profile, config, budgets, startupP50Ms: percentile(startup,.5),
    startupP95Ms: percentile(startup,.95), turnP50Ms: percentile(turns,.5), turnP95Ms: percentile(turns,.95),
    maxInFlight, turns: seen.size, workers: workers.map(({ durations, ...w }) => w) }, null, 2));
} finally {
  clearTimeout(deadline);
  for (const child of active) child.kill('SIGKILL');
  if (server.listening) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
  await rm(root, { recursive: true, force: true });
}
