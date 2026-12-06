// Shared real CLI and model-protocol execution. No grading or reward writes.
import { createServer } from 'node:http';
import { once } from 'node:events';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { limits, prepareRequest, usageFromSse, verifyEvalWorkspace } from './agentEvalTask.mjs';
import { offlineModel, offlineResponse } from './agentEvalOffline.mjs';
const exec = promisify(execFile);
export const cleanEvalEnv = { PATH: process.env.PATH ?? '/usr/bin:/bin', LANG: 'C.UTF-8' };
export async function executeEvalTask({ task, project, home, entry, mode, model, key, upstream, stats, provider, onStage }) {
  const offline = mode !== 'real';
  if (offline && (!['--offline', '--offline-negative'].includes(mode) || model !== offlineModel || key !== undefined || upstream !== undefined)) throw Error('Invalid offline provider configuration');
  const cleanEnv = cleanEvalEnv;
  let workspaceEvidence;
  const server = createServer(async (req, res) => {
    try {
      if (req.method !== 'POST' || req.url !== '/v1/chat/completions') { res.writeHead(404).end(); return; }
      let raw = '';
      for await (const part of req) {
        raw += part;
        if (Buffer.byteLength(raw) > limits.requestBytes) throw Error('Request too large');
      }
      const body = prepareRequest(raw, model, stats.requests);
      stats.requests++;
      if (offline) {
        const data = offlineResponse(task, body, stats.requests - 1, mode === '--offline-negative');
        const usage = usageFromSse(data);
        if (!usage) throw Error('Fixture usage missing');
        stats.inputTokens += usage.input; stats.outputTokens += usage.output;
        provider.acceptedResponses++;
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.end(data);
        return;
      }
      const response = await fetch(upstream, { method: 'POST', redirect: 'error',
        headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' },
        body: JSON.stringify(body), signal: AbortSignal.timeout(60000) });
      if (!response.ok || !response.body) {
        provider.rejectedResponses++;
        provider.lastRejectedStatus = response.status;
        res.writeHead(502).end('Upstream rejected evaluation request'); return;
      }
      const chunks = [];
      let size = 0;
      for await (const chunk of response.body) {
        size += chunk.length;
        if (size > limits.responseBytes) throw Error('Response too large');
        chunks.push(Buffer.from(chunk));
      }
      const data = Buffer.concat(chunks);
      const usage = usageFromSse(data.toString('utf8'));
      if (usage) { stats.inputTokens += usage.input; stats.outputTokens += usage.output; }
      else stats.usageComplete = false;
      provider.acceptedResponses++;
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(data);
    } catch {
      provider.proxyErrors++;
      if (!res.headersSent) res.writeHead(502);
      res.end('Evaluation proxy rejected request');
    }
  });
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
