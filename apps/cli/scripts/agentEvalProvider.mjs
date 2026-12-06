// Trusted bounded provider for Harbor host relay.
// Keep the real API key and upstream URL only in the trusted host process.
import { createServer } from 'node:http';
import { limits, prepareRequest, usageFromSse } from './agentEvalTask.mjs';
import { offlineModel, offlineResponse } from './agentEvalOffline.mjs';
import { readBounded } from './agentEvalTransport.mjs';

// Fixed classifications only; never log raw messages, stack, request URL, headers,
// body, network address or arbitrary error.code. A fetch TypeError can wrap
// system/Undici errors in cause, including AggregateError for multiple addresses.
function upstreamError(stage, error) {
  const codes = new Set();
  let timeout = false;
  const pending = [error], seen = new Set();
  while (pending.length && seen.size < 16) {
    const item = pending.shift();
    if (!item || typeof item !== 'object' || seen.has(item)) continue;
    seen.add(item);
    if (typeof item.code === 'string') codes.add(item.code);
    if (item.name === 'TimeoutError') timeout = true;
    if (item.cause) pending.push(item.cause);
    if (Array.isArray(item.errors)) pending.push(...item.errors.slice(0,8));
  }
  const any = (...values) => values.some(v => codes.has(v));
  if (stage === 'upstream_fetch' || stage === 'upstream_read') {
    if (timeout || any('ETIMEDOUT','UND_ERR_CONNECT_TIMEOUT','UND_ERR_HEADERS_TIMEOUT','UND_ERR_BODY_TIMEOUT')) return 'UPSTREAM_TIMEOUT';
    if (any('ENOTFOUND','EAI_AGAIN','EAI_FAIL')) return 'UPSTREAM_DNS';
    if (any('CERT_HAS_EXPIRED','SELF_SIGNED_CERT_IN_CHAIN','DEPTH_ZERO_SELF_SIGNED_CERT','UNABLE_TO_VERIFY_LEAF_SIGNATURE','UNABLE_TO_GET_ISSUER_CERT_LOCALLY','ERR_TLS_CERT_ALTNAME_INVALID','ERR_SSL_WRONG_VERSION_NUMBER','ERR_SSL_TLSV1_ALERT_PROTOCOL_VERSION')) return 'UPSTREAM_TLS';
    if (any('ECONNRESET','ECONNREFUSED','EPIPE','ENETUNREACH','EHOSTUNREACH','UND_ERR_SOCKET')) return 'UPSTREAM_CONNECTION';
  }
  return ({
    request_read:'REQUEST_READ_FAILED', request_validate:'REQUEST_VALIDATION_FAILED',
    fixture:'FIXTURE_RESPONSE_FAILED', upstream_fetch:'UPSTREAM_FETCH_FAILED',
    upstream_read:'UPSTREAM_READ_FAILED', upstream_size:'UPSTREAM_RESPONSE_LIMIT',
    upstream_sse:'UPSTREAM_SSE_INVALID', response_write:'RELAY_RESPONSE_FAILED',
  })[stage] ?? 'PROVIDER_UNKNOWN_FAILURE';
}
export function createEvalProvider({ task, mode, model, key, upstream, stats, provider, fetchUpstream = fetch, onDiagnostic = () => {}, beforeFixtureResponse }) {
  const offline = mode !== 'real';
  const recovery = mode === '--offline-recovery';
  let firstRequest;
  if (recovery && (task.id !== 'bug-fix' || beforeFixtureResponse !== undefined)) throw Error('Invalid recovery fixture');
  if (!offline && beforeFixtureResponse !== undefined) throw Error('Fixture control is offline-only');
  if (offline && (!['--offline', '--offline-negative', '--offline-recovery'].includes(mode) || model !== offlineModel || key !== undefined || upstream !== undefined)) throw Error('Invalid offline provider configuration');
  if (!offline) {
    if (typeof key !== 'string' || !key.trim() || typeof model !== 'string' || !model.trim()) throw Error('Missing real provider configuration');
    const endpoint = new URL(upstream);
    if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password || endpoint.search || endpoint.hash || !endpoint.pathname.endsWith('/chat/completions')) throw Error('Invalid upstream endpoint');
  }
  return createServer(async (req, res) => {
    let stage = 'request_read';
    try {
      if (req.method !== 'POST' || req.url !== '/v1/chat/completions') { res.writeHead(404).end(); return; }
      const raw = await readBounded(req, limits.requestBytes);
      stage = 'request_validate';
      const body = prepareRequest(raw.toString('utf8'), model, stats.requests);
      if (body.n !== undefined && body.n !== 1) throw Error('Multiple completions not allowed');
      stats.requests++;
      if (offline) {
        stage = 'fixture';
        if (recovery && stats.requests === 1) {
          // Validate the initial fixture request before reproducing the host's
          // pre-response timeout classification and HTTP 502. No network call.
          offlineResponse(task, body, 0);
          firstRequest = JSON.stringify(body);
          stage = 'upstream_fetch';
          throw new DOMException('Injected offline initial request timeout', 'TimeoutError');
        }
        if (recovery && stats.requests === 2) {
          if (firstRequest !== JSON.stringify(body)) throw Error('Recovery request differs from initial request');
          firstRequest = undefined;
        }
        const data = offlineResponse(task, body, stats.requests - (recovery ? 2 : 1), mode === '--offline-negative');
        if (beforeFixtureResponse) await beforeFixtureResponse(stats.requests);
        const usage = usageFromSse(data);
        if (!usage) throw Error('Fixture usage missing');
        stats.inputTokens += usage.input; stats.outputTokens += usage.output;
        provider.acceptedResponses++;
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.end(data);
        return;
      }
      stage = 'upstream_fetch';
      const response = await fetchUpstream(upstream, { method: 'POST', redirect: 'error',
        headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' },
        body: JSON.stringify(body), signal: AbortSignal.timeout(60000) });
      if (!response.ok || !response.body) {
        provider.rejectedResponses++;
        provider.lastRejectedStatus = response.status;
        onDiagnostic({stage:'upstream_http',code:'UPSTREAM_HTTP_REJECTED',attempt:stats.requests,status:response.status});
        res.writeHead(502).end('Upstream rejected evaluation request'); return;
      }
      stage = 'upstream_read';
      const chunks = [];
      let size = 0;
      for await (const chunk of response.body) {
        size += chunk.length;
        if (size > limits.responseBytes) { stage = 'upstream_size'; throw Error('Response too large'); }
        chunks.push(Buffer.from(chunk));
      }
      const data = Buffer.concat(chunks);
      stage = 'upstream_sse';
      const usage = usageFromSse(data.toString('utf8'));
      if (!usage) onDiagnostic({stage,code:'UPSTREAM_USAGE_MISSING',attempt:stats.requests});
      if (usage) { stats.inputTokens += usage.input; stats.outputTokens += usage.output; }
      else stats.usageComplete = false;
      provider.acceptedResponses++;
      stage = 'response_write';
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(data);
    } catch (error) {
      provider.proxyErrors++;
      onDiagnostic({stage,code:upstreamError(stage,error),attempt:stats.requests});
      if (!res.headersSent) res.writeHead(502);
      res.end('Evaluation proxy rejected request');
    }
  });
}
