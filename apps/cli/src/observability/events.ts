import type { Attributes } from '@opentelemetry/api'
import { trace } from '@opentelemetry/api'
import { recordDiagnosticEvent, isDebugMode, debugCaptureToken } from './debugLog.js'

// Monotonically increasing counter for ordering events within a session
let eventSequence = 0

// Ocean's content-free telemetry profile never exports user prompts.
export function redactIfDisabled(_content: string): string {
  return '<REDACTED>'
}

export async function logOTelEvent(
  eventName: string,
  metadata: { [key: string]: string | undefined } = {},
  capture: object | null = debugCaptureToken() ?? null,
): Promise<void> {
  try {
  const span = trace.getActiveSpan()
  if (!isDebugMode() && !span?.isRecording()) return
  const attributes: Attributes = {
    'event.name': eventName,
    'event.timestamp': new Date().toISOString(),
    'event.sequence': eventSequence++,
  }

  // Add metadata as attributes - all values are already strings
  for (const [key, value] of Object.entries(metadata)) {
    if (value !== undefined && isSafeMetadata(key, value)) {
      attributes[key] = value
    }
  }

  // Use the already-active Core span and the explicit local debug sink.
  if (!['api_query', 'api_request', 'api_error', 'api_retry'].includes(eventName)) return
  if (capture && capture === debugCaptureToken()) recordDiagnosticEvent(eventName, attributes)
  span?.addEvent(`ocean.${eventName}`, attributes)
  } catch { /* optional telemetry must never change execution */ }
}

function isSafeMetadata(key: string, value: string): boolean {
  if (['attempt', 'duration_ms', 'duration_including_retries_ms', 'ttft_ms', 'input_tokens', 'output_tokens', 'cache_read_tokens', 'cache_creation_tokens', 'estimated_cost_micro_usd', 'message_count', 'status_code', 'delay_ms', 'text_length', 'thinking_length', 'tool_count'].includes(key)) return /^\d{1,15}$/.test(value)
  if (key === 'request_id') return /^[a-f0-9-]{36}$/.test(value)
  if (key === 'finish_reason') return ['stop', 'length', 'content-filter', 'tool-calls', 'error', 'other', 'unknown'].includes(value)
  if (key === 'gateway') return ['litellm', 'helicone', 'portkey', 'cloudflare-ai-gateway', 'kong', 'braintrust', 'databricks'].includes(value)
  if (key === 'price_tier') return value === 'peak' || value === 'offPeak'
  if (key === 'purpose') return value === 'agent' || value === 'summary'
  if (key === 'outcome') return ['success', 'failed', 'cancelled'].includes(value)
  if (key === 'streaming') return value === 'true' || value === 'false'
  return false
}
