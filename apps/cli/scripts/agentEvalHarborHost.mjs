// Host-only provider for D2.2 deterministic Harbor trials. Never packaged into Agent.
// The parent closes stdin after Trial.run; no secret, arbitrary upstream or paid model.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { chmod, lstat } from 'node:fs/promises';
import { dirname } from 'node:path';
import { cases } from './agentEvalTask.mjs';
import { offlineModel } from './agentEvalOffline.mjs';
import { createEvalProvider } from './agentEvalProvider.mjs';

const [socket, taskId, mode, ...extra] = process.argv.slice(2);
let server;
try {
  assert.ok(process.platform === 'linux' && socket?.startsWith('/') && !extra.length);
  const parent = await lstat(dirname(socket));
  assert.ok(parent.isDirectory() && !parent.isSymbolicLink() && parent.uid === process.getuid() && (parent.mode & 0o077) === 0);
  await assert.rejects(lstat(socket), {code:'ENOENT'});
  const task = cases.find(c => c.id === taskId);
  assert.ok(task && ['--offline','--offline-negative'].includes(mode));
  const stats = {requests:0,inputTokens:0,outputTokens:0,usageComplete:true};
  const provider = {acceptedResponses:0,rejectedResponses:0,proxyErrors:0,lastRejectedStatus:null};
  server = createEvalProvider({task,mode,model:offlineModel,stats,provider});
  server.listen(socket);
  await once(server,'listening');
  // Only this inode is bind-mounted in the container. Its host parent is 0700.
  await chmod(socket,0o666);
  console.log('READY');
  for await (const _chunk of process.stdin) { /* parent retains only the lifetime pipe */ }
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  console.log(JSON.stringify({...stats,provider}));
} catch {
  console.error('OCEAN_HOST_RELAY_FAILED');
  process.exitCode = 1;
  if (server?.listening) {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
}
