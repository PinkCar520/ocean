// Fixed, bounded model-only transport; no generic HTTP proxy or network destination.
import { createServer, request } from 'node:http';
import { limits, usageFromSse } from './agentEvalTask.mjs';

export const modelRoute = '/v1/chat/completions';
export async function readBounded(stream, maximum) {
  const chunks = [];
  let size = 0;
  for await (const part of stream) {
    const bytes = Buffer.isBuffer(part) ? part : Buffer.from(part);
    size += bytes.length;
    if (size > maximum) throw Error('Transport payload too large');
    chunks.push(bytes);
  }
  return Buffer.concat(chunks);
}

// This side has no provider credential. Only the host selects the real upstream.
// The socket path is supplied by trusted task setup, never by an HTTP request.
export function createEvalRelay(socketPath, accounting) {
  if (typeof socketPath !== 'string' || !socketPath.startsWith('/') || socketPath.includes('\0')) throw Error('Invalid local socket path');
  return createServer(async (req, res) => {
    if (req.method !== 'POST' || req.url !== modelRoute) {
      res.writeHead(404).end();
      return;
    }
    let outbound;
    try {
      const body = await readBounded(req, limits.requestBytes);
      if (accounting) accounting.stats.requests++;
      const response = await new Promise((resolve, reject) => {
        outbound = request({
          socketPath, method: 'POST', path: modelRoute, agent: false,
          headers: {'content-type': 'application/json', 'content-length': body.length},
          signal: AbortSignal.timeout(65000),
        }, resolve);
        outbound.once('error', reject);
        outbound.end(body);
      });
      const data = await readBounded(response, limits.responseBytes);
      if (response.statusCode !== 200 || response.headers['content-type'] !== 'text/event-stream') throw Error('Rejected model response');
      if (accounting) {
        const usage = usageFromSse(data.toString('utf8'));
        if (usage) {
          accounting.stats.inputTokens += usage.input;
          accounting.stats.outputTokens += usage.output;
        } else accounting.stats.usageComplete = false;
        accounting.provider.acceptedResponses++;
      }
      res.writeHead(200, {'content-type':'text/event-stream'}).end(data);
    } catch {
      if (accounting) accounting.provider.proxyErrors++;
      outbound?.destroy();
      if (!res.headersSent) res.writeHead(502);
      res.end('Evaluation relay rejected request');
    }
  });
}
