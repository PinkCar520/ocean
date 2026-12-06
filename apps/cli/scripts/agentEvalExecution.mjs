// Shared real CLI and model-protocol execution. No grading or reward writes.
import { once } from 'node:events';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { limits, verifyEvalWorkspace } from './agentEvalTask.mjs';
import { createEvalProvider } from './agentEvalProvider.mjs';
import { createEvalRelay } from './agentEvalTransport.mjs';
const exec = promisify(execFile);
export const cleanEvalEnv = { PATH: process.env.PATH ?? '/usr/bin:/bin', LANG: 'C.UTF-8' };
export async function executeEvalTask({ task, project, home, entry, mode, model, key, upstream, stats, provider, onStage, relaySocket }) {
  const offline = mode !== 'real';
  const cleanEnv = cleanEvalEnv;
  let workspaceEvidence;
  if (relaySocket && (key !== undefined || upstream !== undefined)) throw Error('Relay cannot receive provider credentials');
  const server = relaySocket
    ? createEvalRelay(relaySocket, {stats, provider})
    : createEvalProvider({ task, mode, model, key, upstream, stats, provider });
  try {
    onStage('proxy_startup');
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const addr = server.address();
    const env = { ...cleanEnv, HOME: home, USERPROFILE: home, OCEAN_API_KEY: 'eval-local-only',
      OCEAN_GATEWAY_URL: 'http://127.0.0.1:1', DEFAULT_AI_PROVIDER: 'local',
      LOCAL_MODEL: model, LOCAL_API_KEY: 'eval-local-only', LOCAL_BASE_URL: 'http://127.0.0.1:' + addr.port + '/v1' };
    onStage('cli_process');
    const run = exec(process.execPath, [entry, '-p', '--output-format', 'json', '--workspace', project,
      '--user', 'agent-eval', '--model', model, '--tools', 'file_read,file_edit,file_write',
      '--setting-sources', '', '--allow-tool', 'file_edit', '--allow-tool', 'file_write',
      '--max-turns', String(limits.requests), task.prompt], { cwd: project, env, timeout: limits.milliseconds, maxBuffer: 2 * 1024 * 1024 });
    run.child.stdin.end();
    const execution = await run;
    onStage('cli_output');
    const result = JSON.parse(execution.stdout);
    onStage('cli_status');
    if (result?.status !== 'succeeded') throw Error('CLI execution failed');
    onStage('model_requests');
    if (stats.requests < 1 || (offline && (stats.requests !== 3 || provider.acceptedResponses !== 3 || provider.proxyErrors !== 0))) throw Error('Incomplete model requests');
    onStage('provider_usage');
    if (!stats.usageComplete) throw Error('Provider did not report token usage');
    onStage('workspace_integrity');
    workspaceEvidence = await verifyEvalWorkspace(project, { sessionId: result.sessionId, userId: 'agent-eval', source: task.source });
    return workspaceEvidence;
  } finally {
    if (server.listening) { server.closeAllConnections(); await new Promise(done => server.close(done)); }
  }
}
