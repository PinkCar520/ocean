import { AsyncLocalStorage } from 'node:async_hooks';
import { logOTelEvent } from './events.js';
import { debugCaptureToken } from './debugLog.js';
import { estimateCost, priceTierAt, parseModelRoutingConfig, priceCalendarFromConfig } from '@ocean/core';

// Reference services/api/logging.ts: gateway fingerprints and detection.
type KnownGateway =
  | 'litellm'
  | 'helicone'
  | 'portkey'
  | 'cloudflare-ai-gateway'
  | 'kong'
  | 'braintrust'
  | 'databricks'

// Gateway fingerprints for detecting AI gateways from response headers
const GATEWAY_FINGERPRINTS: Partial<
  Record<KnownGateway, { prefixes: string[] }>
> = {
  // https://docs.litellm.ai/docs/proxy/response_headers
  litellm: {
    prefixes: ['x-litellm-'],
  },
  // https://docs.helicone.ai/helicone-headers/header-directory
  helicone: {
    prefixes: ['helicone-'],
  },
  // https://portkey.ai/docs/api-reference/response-schema
  portkey: {
    prefixes: ['x-portkey-'],
  },
  // https://developers.cloudflare.com/ai-gateway/evaluations/add-human-feedback-api/
  'cloudflare-ai-gateway': {
    prefixes: ['cf-aig-'],
  },
  // https://developer.konghq.com/ai-gateway/ — X-Kong-Upstream-Latency, X-Kong-Proxy-Latency
  kong: {
    prefixes: ['x-kong-'],
  },
  // https://www.braintrust.dev/docs/guides/proxy — x-bt-used-endpoint, x-bt-cached
  braintrust: {
    prefixes: ['x-bt-'],
  },
}

// Gateways that use provider-owned domains (not self-hosted), so the
// ANTHROPIC_BASE_URL hostname is a reliable signal even without a
// distinctive response header.
const GATEWAY_HOST_SUFFIXES: Partial<Record<KnownGateway, string[]>> = {
  // https://docs.databricks.com/aws/en/ai-gateway/
  databricks: [
    '.cloud.databricks.com',
    '.azuredatabricks.net',
    '.gcp.databricks.com',
  ],
}

export function detectGateway({
  headers,
  baseUrl,
}: {
  headers?: globalThis.Headers
  baseUrl?: string
}): KnownGateway | undefined {
  if (headers) {
    // Header names are already lowercase from the Headers API
    const headerNames: string[] = []
    headers.forEach((_, key) => headerNames.push(key))
    for (const [gw, { prefixes }] of Object.entries(GATEWAY_FINGERPRINTS)) {
      if (prefixes.some(p => headerNames.some(h => h.startsWith(p)))) {
        return gw as KnownGateway
      }
    }
  }

  if (baseUrl) {
    try {
      const host = new URL(baseUrl).hostname.toLowerCase()
      for (const [gw, suffixes] of Object.entries(GATEWAY_HOST_SUFFIXES)) {
        if (suffixes.some(s => host.endsWith(s))) {
          return gw as KnownGateway
        }
      }
    } catch {
      // malformed URL — ignore
    }
  }

  return undefined
}


// Attach response observations to the exact provider attempt, not global session
// state. Concurrent subagents and retries must not overwrite one another.
type AttemptPurpose = 'agent' | 'summary';
type AttemptState = { requestId: string; attempt: number; purpose: AttemptPurpose; started: number; firstTokenMs?: number; response: Record<string, string>; capture?: object; };
const attemptContext = new AsyncLocalStorage<AttemptState>();
export function currentApiAttempt(): { requestId: string; attempt: number; purpose: AttemptPurpose } | undefined {
  const state = attemptContext.getStore();
  return state ? { requestId: state.requestId, attempt: state.attempt, purpose: state.purpose } : undefined;
}
export function observeFirstToken(): void {
  const state = attemptContext.getStore();
  if (state && state.firstTokenMs === undefined) state.firstTokenMs = Math.round(performance.now() - state.started);
}
export function observeApiResponse(value: { modelId?: string; usage?: { inputTokens?: number; outputTokens?: number; inputTokenDetails?: { cacheReadTokens?: number; cacheWriteTokens?: number } }; finishReason?: string; textLength?: number; thinkingLength?: number; toolCount?: number }): void {
  const state = attemptContext.getStore();
  if (!state) return;
  for (const [key, count] of Object.entries({ input_tokens: value.usage?.inputTokens, output_tokens: value.usage?.outputTokens, cache_read_tokens: value.usage?.inputTokenDetails?.cacheReadTokens, cache_creation_tokens: value.usage?.inputTokenDetails?.cacheWriteTokens, text_length: value.textLength, thinking_length: value.thinkingLength, tool_count: value.toolCount })) {
    if (typeof count === 'number' && Number.isSafeInteger(count) && count >= 0) state.response[key] = String(count);
  }
  // Estimated cost at the tier in effect for this response; unknown
  // model or missing cache split records nothing rather than guessing.
  const { inputTokens, outputTokens } = value.usage ?? {};
  const cacheRead = value.usage?.inputTokenDetails?.cacheReadTokens;
  if (value.modelId && Number.isSafeInteger(inputTokens) && Number.isSafeInteger(outputTokens)
    && Number.isSafeInteger(cacheRead) && (cacheRead as number) <= (inputTokens as number)) {
    try {
      const tier = priceTierAt(new Date(), priceCalendarFromConfig(parseModelRoutingConfig(process.env.OCEAN_MODEL_ROUTING)));
      const cost = estimateCost(value.modelId, {
        cachedInputTokens: cacheRead,
        inputTokens: (inputTokens as number) - (cacheRead as number),
        outputTokens: outputTokens as number,
      }, tier);
      if (cost !== undefined) {
        state.response.estimated_cost_micro_usd = String(Math.round(cost * 1_000_000));
        state.response.price_tier = tier;
      }
    } catch { /* telemetry must never break execution */ }
  }
  if (value.finishReason) state.response.finish_reason = value.finishReason;
}
export function observeApiGateway(headers: Headers): void {
  const state = attemptContext.getStore();
  if (state) {
    const gateway = detectGateway({ headers });
    if (gateway) state.response.gateway = gateway;
  }
}
export async function logApiAttempt<T>(requestId: string, attempt: number, logicalStarted: number, messageCount: number | undefined, streaming: boolean | undefined, signal: AbortSignal | undefined, work: () => Promise<T>, purpose: AttemptPurpose = 'agent'): Promise<T> {
  const state: AttemptState = { requestId, attempt, purpose, started: performance.now(), response: {}, capture: debugCaptureToken() };
  return attemptContext.run(state, async () => {
    const identity = { request_id: requestId, attempt: String(attempt), purpose, ...(messageCount !== undefined && { message_count: String(messageCount) }), ...(streaming !== undefined && { streaming: String(streaming) }) };
    void logOTelEvent('api_query', identity, state.capture ?? null);
    const timing = () => ({ ...identity, ...state.response, duration_ms: String(Math.round(performance.now() - state.started)), duration_including_retries_ms: String(Math.round(performance.now() - logicalStarted)), ...(state.firstTokenMs !== undefined && { ttft_ms: String(state.firstTokenMs) }) });
    try {
      const result = await work();
      void logOTelEvent('api_request', { ...timing(), outcome: 'success' }, state.capture ?? null);
      return result;
    } catch (error) {
      const status = error && typeof error === 'object' && 'statusCode' in error ? error.statusCode : undefined;
      void logOTelEvent('api_error', { ...timing(), outcome: signal?.aborted ? 'cancelled' : 'failed', ...(typeof status === 'number' && { status_code: String(status) }) }, state.capture ?? null);
      throw error;
    }
  });
}
