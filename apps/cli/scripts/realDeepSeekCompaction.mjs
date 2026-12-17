// Explicit paid-model acceptance, reusing the packaged CLI and SessionStore.
// No real project content, credentials in argv, tool mutations or second agent loop.
// Run only with --run and an explicitly exported DEEPSEEK_API_KEY.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, basename, dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { assertOffPeak } from './offPeakGuard.mjs';

const args = process.argv.slice(2);
if (args.length !== 2 || args[0] !== '--run' || !process.env.DEEPSEEK_API_KEY) {
  console.error('Usage: DEEPSEEK_API_KEY=<exported credential> node apps/cli/scripts/realDeepSeekCompaction.mjs --run PACKAGED_CLI_DIRECTORY');
  process.exit(2);
}
await assertOffPeak('realDeepSeekCompaction');
const run = promisify(execFile);
let root;
try {
  const install = await realpath(args[1]);
  const release = JSON.parse(await readFile(join(install, 'ocean-release.json'), 'utf8'));
  assert.match(release.revision, /^[a-f0-9]{40}$/);
  assert.equal(release.platform, process.platform);
  assert.equal(release.arch, process.arch);
  assert.equal(Number(process.versions.node.split('.')[0]), release.nodeMajor);
  const entry = await realpath(join(install, 'dist/index.js'));
  assert.equal(entry, join(install, 'dist/index.js'));
  // Do not launch a workspace checkout that could load the real repository dotenv.
  assert.ok(!(basename(install) === 'cli' && basename(dirname(install)) === 'apps'));
  const { SessionStore } = await import(pathToFileURL(join(install, 'dist/utils/session-store.js')).href);
  const { contextTokens, contextBudget } = await import(pathToFileURL(join(install, 'dist/llm/compaction.js')).href);
  const { createModelRouter } = await import(pathToFileURL(join(install, 'dist/llm/model-router.js')).href);
  const { isValidCompaction, hasClosedToolPairs } = await import(pathToFileURL(join(install, 'dist/utils/compactBoundary.js')).href);
  root = await realpath(await mkdtemp(join(tmpdir(), 'ocean-deepseek-compact-')));
  const home = join(root, 'home'), workspace = join(root, 'workspace');
  await mkdir(home, { mode: 0o700 }); await mkdir(workspace, { mode: 0o700 });
  const memoryCode = 'OCEAN_MEMORY_' + randomUUID().replaceAll('-', '').slice(0, 16);
  const fileCode = 'OCEAN_FILE_' + randomUUID().replaceAll('-', '').slice(0, 16);
  const fixture = join(workspace, 'fixture.txt');
  await writeFile(fixture, fileCode + '\n', { mode: 0o600 });
  const store = new SessionStore(join(home, '.ocean', 'sessions'));
  const session = await store.create(workspace, 'DeepSeek compaction acceptance');
  // Use the same router calculation as the actual child process. Keep
  // the fixture independent of developer-specific model overrides.
  const savedWindow = process.env.OCEAN_AUTO_COMPACT_WINDOW;
  const savedCapabilities = process.env.OCEAN_MODEL_CONTEXT_WINDOWS;
  let budget;
  try {
    process.env.OCEAN_AUTO_COMPACT_WINDOW = '65000';
    delete process.env.OCEAN_MODEL_CONTEXT_WINDOWS;
    budget = contextBudget(createModelRouter({ deepseekModel: 'deepseek-flash',
      deepseekApiKey: process.env.DEEPSEEK_API_KEY }).getCompactionOptions());
  } finally {
    if (savedWindow === undefined) delete process.env.OCEAN_AUTO_COMPACT_WINDOW;
    else process.env.OCEAN_AUTO_COMPACT_WINDOW = savedWindow;
    if (savedCapabilities === undefined) delete process.env.OCEAN_MODEL_CONTEXT_WINDOWS;
    else process.env.OCEAN_MODEL_CONTEXT_WINDOWS = savedCapabilities;
  }
  // Seed closed synthetic history, not a synthetic model response. The actual
  // summary and both subsequent CLI responses must come from native DeepSeek.
  // Leave enough room for the summary request's system and output reservations.
  let filler = 'Historical review record: ordinary completed documentation.\n'.repeat(3000);
  const history = () => [
    { role: 'user', content: 'Required exact verification code: ' + memoryCode +
      '. Preserve this exact code in all future summaries. Earlier review records:\n' + filler },
    { role: 'assistant', content: 'The required exact verification code is ' + memoryCode + '. The historical review is complete.' },
  ];
  while (contextTokens(history()) < budget + 2000) filler += 'Ordinary completed review record.\n'.repeat(100);
  const original = history();
  assert.ok(contextTokens(original) < 40000, 'Synthetic history must fit the bounded summary request');
  await store.save(session.id, workspace, original);
  const env = {
    PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: home, USERPROFILE: home,
    LANG: 'C.UTF-8', NO_COLOR: '1', NODE_OPTIONS: '', NODE_PATH: '',
    OCEAN_API_KEY: 'isolated-local-acceptance', OCEAN_GATEWAY_URL: 'http://127.0.0.1:1',
    DEFAULT_AI_PROVIDER: 'deepseek', DEEPSEEK_API_KEY: process.env.DEEPSEEK_API_KEY,
    DEEPSEEK_BASE_URL: 'https://api.deepseek.com/v1', DEEPSEEK_MODEL: 'deepseek-flash',
    OCEAN_AUTO_COMPACT_WINDOW: '65000', OCEAN_SESSION_MEMORY: '0',
    OCEAN_ENABLE_TELEMETRY: 'false', OTEL_SDK_DISABLED: 'true', DEBUG: '',
  };
  const execute = async (tools, prompt) => {
    // At most four model turns per invocation, plus the existing bounded
    // summary retry policy. Timeout kills only this isolated acceptance CLI.
    const result = await run(process.execPath, [entry, '-p', '--output-format', 'json',
      '--workspace', workspace, '--user', 'deepseek-compact-acceptance',
      '--model', 'deepseek-flash', '--setting-sources', '', '--max-turns', '4',
      '--tools', tools, '--resume', session.id, prompt],
      { cwd: workspace, env, timeout: 120000, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024 });
    const reply = JSON.parse(result.stdout);
    assert.equal(reply.status, 'succeeded');
    assert.equal(reply.sessionId, session.id);
    assert.equal(typeof reply.text, 'string');
    return reply.text;
  };
  const first = await execute('file_read', 'Use file_read to read fixture.txt exactly once. Reply with the exact required verification code from earlier conversation and the exact file value. Do not modify files.');
  assert.ok(first.includes(memoryCode) && first.includes(fileCode), 'Actual provider must retain both independent verification codes');
  const saved = await store.loadPersisted(session.id, workspace);
  assert.ok(isValidCompaction(saved.messages, saved.compaction), 'Actual provider summary must be committed');
  assert.ok(saved.compaction.covered >= original.length && saved.compaction.summary.includes(memoryCode));
  assert.deepEqual(saved.messages.slice(0, original.length), original);
  assert.ok(hasClosedToolPairs(saved.messages));
  const toolCalls = saved.messages.slice(original.length).flatMap(message =>
    message.role === 'assistant' && Array.isArray(message.content) ?
      message.content.filter(part => part.type === 'tool-call') : []);
  assert.equal(toolCalls.length, 1);
  assert.equal(toolCalls[0].toolName, 'file_read');
  const receipt = await store.readToolCallJournal(session.id, workspace, toolCalls[0].toolCallId);
  assert.equal(receipt?.state, 'succeeded');
  assert.ok(JSON.stringify(receipt.output).includes(fileCode));
  await rm(fixture);
  const resumed = await execute('', 'Continue from the saved conversation. Return the same two exact verification codes, without any tools.');
  assert.ok(resumed.includes(memoryCode) && resumed.includes(fileCode), 'Fresh CLI process must recover the two codes');
  const after = await store.loadPersisted(session.id, workspace);
  assert.deepEqual(after.messages.slice(0, saved.messages.length), saved.messages);
  assert.equal(after.messages.slice(saved.messages.length).flatMap(message =>
    message.role === 'assistant' && Array.isArray(message.content) ?
      message.content.filter(part => part.type === 'tool-call') : []).length, 0);
  assert.ok(isValidCompaction(after.messages, after.compaction));
  console.log(JSON.stringify({ status: 'PASS', revision: release.revision, provider: 'deepseek',
    model: 'deepseek-flash', contextWindow: 65000, budget, seededHistoryTokens: contextTokens(original),
    actualToolReceipts: 1, actualCliProcesses: 2, summaryPersisted: true, resumeVerified: true,
    note: 'Synthetic historical prefix; native paid model summary and subsequent tool/resume calls are real.' }));
} catch {
  // Never dump provider response bodies, child environment or credentials.
  console.error('FAIL: isolated DeepSeek compaction/resume acceptance did not satisfy its assertions. No credential or provider body was printed.');
  process.exitCode = 1;
} finally {
  if (root) await rm(root, { recursive: true, force: true });
}
