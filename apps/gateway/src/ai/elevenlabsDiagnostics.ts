/** Only fixed known classifications are retained; never expose vendor messages, payloads, URLs or credentials. */
const CODES = new Set([
  'voice_not_found', 'voice_access_denied', 'invalid_voice_id', 'model_not_found',
  'unsupported_model', 'invalid_parameters', 'invalid_output_format', 'invalid_request',
  'invalid_api_key', 'missing_api_key', 'authentication_error', 'authorization_error',
  'missing_permissions', 'permission_denied', 'payment_required', 'quota_exceeded',
  'insufficient_credits', 'free_users_not_allowed', 'subscription_required',
  'rate_limit_exceeded', 'concurrent_limit_exceeded', 'too_many_concurrent_requests',
  'system_busy', 'internal_error', 'service_unavailable', 'validation_error',
  'text_too_short', 'text_too_long', 'invalid_text', 'empty_text',
  'invalid_message', 'invalid_model', 'model_access_denied', 'unauthorized',
]);

export function speechErrorCode(value: unknown): string {
  if (typeof value === 'string') return CODES.has(value) ? value : 'unknown';
  if (!value || typeof value !== 'object') return 'unknown';
  const data = value as Record<string, unknown>;
  const detail = data.detail && typeof data.detail === 'object'
    ? data.detail as Record<string, unknown> : data;
  for (const field of [detail.code, detail.status, detail.type, data.error, data.code]) {
    if (typeof field === 'string' && CODES.has(field)) return field;
  }
  return 'unknown';
}

export class SpeechProviderFailure extends Error {
  constructor(message: 'Speech provider failed.' | 'Realtime speech provider failed.', readonly diagnostic: string) {
    super(message);
  }
}

/** Read at most 8 KiB from an unsuccessful HTTP response. The adapter's existing
 * request deadline remains active during body consumption. No body is logged. */
export async function speechHttpFailure(response: Response): Promise<SpeechProviderFailure> {
  let code = 'unknown';
  const reader = response.body?.getReader();
  if (reader) {
    try {
      const chunks: Uint8Array[] = [];
      let size = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) {
          code = speechErrorCode(JSON.parse(Buffer.concat(chunks).toString('utf8')));
          break;
        }
        size += value.length;
        if (size > 8192) break;
        chunks.push(value);
      }
    } catch { /* keep unknown */ }
    finally {
      await reader.cancel().catch(() => undefined);
      reader.releaseLock();
    }
  }
  const status = response.status >= 100 && response.status <= 599 ? response.status : 0;
  return new SpeechProviderFailure('Speech provider failed.', 'http_status_' + status + ':' + code);
}
