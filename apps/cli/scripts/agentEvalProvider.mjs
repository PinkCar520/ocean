// Trusted bounded provider: shared by the existing runner and future Harbor host relay.
// Keep the real API key and upstream URL only in the trusted host process.
import { createServer } from 'node:http';
import { limits, prepareRequest, usageFromSse } from './agentEvalTask.mjs';
import { offlineModel, offlineResponse } from './agentEvalOffline.mjs';
import { readBounded } from './agentEvalTransport.mjs';

export function createEvalProvider({ task, mode, model, key, upstream, stats, provider, fetchUpstream = fetch }) {
  const offline = mode !== 'real';
  if (offline && (!['--offline', '--offline-negative'].includes(mode) || model !== offlineModel || key !== undefined || upstream !== undefined)) throw Error('Invalid offline provider configuration');
  if (!offline) {
    if (typeof key !== 'string' || !key.trim() || typeof model !== 'string' || !model.trim()) throw Error('Missing real provider configuration');
    const endpoint = new URL(upstream);
    if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password || endpoint.search || endpoint.hash || !endpoint.pathname.endsWith('/chat/completions')) throw Error('Invalid upstream endpoint');
  }
  return createServer(async (req, res) => {
    try {
      if (req.method !== 'POST' || req.url !== '/v1/chat/completions') { res.writeHead(404).end(); return; }
      const raw = await readBounded(req, limits.requestBytes);
      const body = prepareRequest(raw.toString('utf8'), model, stats.requests);
      if (body.n !== undefined && body.n !== 1) throw Error('Multiple completions not allowed');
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
      const response = await fetchUpstream(upstream, { method: 'POST', redirect: 'error',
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
}
