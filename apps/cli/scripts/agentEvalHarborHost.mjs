// Host-only bounded model provider; never packaged into Agent.
// The parent closes stdin after Trial.run; the fixed real endpoint and key stay here.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { chmod, lstat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { cases } from './agentEvalTask.mjs';
import { offlineModel } from './agentEvalOffline.mjs';
import { createEvalProvider } from './agentEvalProvider.mjs';
import { assertOffPeak } from './offPeakGuard.mjs';

const [socket, taskId, mode, ...extra] = process.argv.slice(2);
let server;
try {
  const holdFirst = extra.length === 1 && extra[0] === '--hold-first-fixture' && mode === '--offline';
  assert.ok(process.platform === 'linux' && socket?.startsWith('/') && (!extra.length || holdFirst));
  const parent = await lstat(dirname(socket));
  assert.ok(parent.isDirectory() && !parent.isSymbolicLink() && parent.uid === process.getuid() && (parent.mode & 0o077) === 0);
  await assert.rejects(lstat(socket), {code:'ENOENT'});
  const task = cases.find(c => c.id === taskId);
  assert.ok(task && ['--offline','--offline-negative','real'].includes(mode));
  const real = mode === 'real';
  if (real) await assertOffPeak('agentEvalHarborHost');
  const model = real ? process.env.OCEAN_EVAL_MODEL : offlineModel;
  const key = real ? process.env.OCEAN_EVAL_API_KEY : undefined;
  const base = real ? new URL(process.env.OCEAN_EVAL_BASE_URL) : undefined;
  if (real) assert.ok(/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/.test(model) && model !== offlineModel && base.protocol === 'https:' && !base.username && !base.password && !base.search && !base.hash);
  const upstream = real ? base.href.replace(/\/$/, '') + '/chat/completions' : undefined;
  const stats = {requests:0,inputTokens:0,outputTokens:0,usageComplete:true};
  const provider = {acceptedResponses:0,rejectedResponses:0,proxyErrors:0,lastRejectedStatus:null};
  const diagnostics = [];
  server = createEvalProvider({task,mode,model,key,upstream,stats,provider,
    onDiagnostic: entry => { if (diagnostics.length < 16) diagnostics.push(entry); },
    ...(holdFirst ? {beforeFixtureResponse: async attempt => {
      assert.equal(attempt,1);
      // Only the socket inode is mounted. This readiness marker stays host-only.
      await writeFile(join(dirname(socket),'first-request'), '1', {flag:'wx',mode:0o600});
      // Deliberately keep the valid fixture response in flight until the trial
      // is cancelled. Closing the host lifetime pipe destroys the connection.
      await new Promise(() => {});
    }} : {})});

  server.listen(socket);
  await once(server,'listening');
  // Only this inode is bind-mounted in the container. Its host parent is 0700.
  await chmod(socket,0o666);
  console.log('READY');
  for await (const _chunk of process.stdin) { /* parent retains only the lifetime pipe */ }
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  console.log(JSON.stringify({...stats,provider,...(diagnostics.length ? {diagnostics} : {})}));
} catch {
  console.error('OCEAN_HOST_RELAY_FAILED');
  process.exitCode = 1;
  if (server?.listening) {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
}
