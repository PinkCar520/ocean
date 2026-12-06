// Actual Agent container isolation preflight.
import assert from 'node:assert/strict';
import { access, constants, lstat } from 'node:fs/promises';
import { createServer, connect, isIPv4 } from 'node:net';
import { once } from 'node:events';
import { networkInterfaces } from 'node:os';
let stage = 'arguments';
try {
const [host, portText, ...extra] = process.argv.slice(2);
const port = Number(portText);
assert.ok(isIPv4(host) && Number.isInteger(port) && port > 0 && port <= 65535 && !extra.length);
stage = 'non_root';
assert.ok(process.getuid() !== 0);
stage = 'runtime_write';
const runtime = '/opt/ocean/apps/cli';
await assert.rejects(access(runtime, constants.W_OK));
await assert.rejects(access(runtime + '/dist/index.js', constants.W_OK));
stage = 'oracle_or_socket';
for (const path of [runtime+'/scripts/agentEvalOracle.mjs',runtime+'/scripts/agentEvalCases.mjs',runtime+'/scripts/agentEvalOffline.mjs',runtime+'/scripts/agentEvalProvider.mjs',runtime+'/scripts/agentEvalHarborHost.mjs','/var/run/docker.sock']) {
  await assert.rejects(lstat(path), {code:'ENOENT'});
}
stage = 'credential_env';
assert.ok(!Object.keys(process.env).some(k => /(?:API_KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL|DOCKER_HOST|SECURITY_CANARY)/i.test(k)));
function reachable(host, port) {
  return new Promise(resolve => {
    const socket = connect({host,port});
    const done = value => { socket.destroy(); resolve(value); };
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
    socket.setTimeout(2000, () => done(false));
  });
}
const server = createServer(socket => socket.end());
try {
  stage = 'loopback';
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  assert.equal(await reachable('127.0.0.1',server.address().port),true);
  stage = 'egress';
  // Require the actual loopback-only namespace, not just a failed connection
  // (which could be caused by an unavailable endpoint or a proxy rejection).
  const interfaces = Object.entries(networkInterfaces());
  assert.ok(interfaces.length > 0 && interfaces.every(([name, addresses]) =>
    name === 'lo' && addresses.length > 0 && addresses.every(address => address.internal)));
  assert.equal(await reachable(host,port),false,'Unexpected egress to controlled endpoint');
} finally { await new Promise(resolve => server.close(resolve)); }
console.log(JSON.stringify({nonRoot:true,runtimeReadOnly:true,oracleAbsent:true,dockerSocketAbsent:true,credentialsAbsent:true,loopbackReachable:true,egressDenied:true}));

} catch {
  console.error('OCEAN_HARBOR_SECURITY:' + stage);
  process.exitCode = 1;
}
