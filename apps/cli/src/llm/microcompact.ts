import type { ModelMessage } from 'ai';
import { projectToolResultValue } from './messageNormalization.js';
import { configuredTimeBasedMC, resolveTimeBasedMCConfig, type TimeBasedMCConfig } from './timeBasedMCConfig.js';

/** Ephemeral replacement for stale tool output; durable history remains intact. */
export const MICROCOMPACT_MARKER = '[Older tool output cleared from model context; the original result remains in session history. Do not replay completed actions.]';

export interface MicrocompactOptions {
  /** Only a root interactive thread has a cache-idle lifecycle. */
  mainThread?: boolean;
  config?: Partial<TimeBasedMCConfig>;
  nowMs?: number;
  minChars?: number;
}

/** The timestamp is stamped by CoreLocalRuntime on a completed model response,
 * never read from tool output or inferred from a session's last file write. */
export function evaluateTimeBasedTrigger(messages: readonly ModelMessage[], options: MicrocompactOptions = {}):
  { gapMinutes: number; config: TimeBasedMCConfig } | undefined {
  const config = resolveTimeBasedMCConfig({ ...configuredTimeBasedMC(), ...options.config });
  if (!options.mainThread || !config.enabled) return undefined;
  let lastAssistant: ModelMessage | undefined;
  for (let index = messages.length - 1; index >= 0; index--) {
    if (messages[index].role === 'assistant') { lastAssistant = messages[index]; break; }
  }
  const completedAt = lastAssistant?.providerOptions?.ocean?.completedAt;
  if (typeof completedAt !== 'string') return undefined;
  const now = options.nowMs ?? Date.now();
  const gapMinutes = (now - Date.parse(completedAt)) / 60_000;
  if (!Number.isFinite(gapMinutes) || gapMinutes < config.gapThresholdMinutes) return undefined;
  return { gapMinutes, config };
}

const ELIGIBLE_TOOLS = new Set([
  'read', 'read_file', 'file_read', 'bash', 'shell', 'exec',
  'grep', 'glob', 'search', 'web_search', 'web_fetch', 'powershell',
]);

function isJsonRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/** Reference time-based content clearing. Keep successful, completed tool
 * identity, original inputs and durable receipts; skip active warm-cache turns. */
export function microcompactMessages(
  messages: ModelMessage[],
  options: MicrocompactOptions = {},
): ModelMessage[] {
  const minChars = options.minChars ?? 1200;
  if (!Number.isSafeInteger(minChars) || minChars < 1) throw new Error('Invalid microcompact options');
  const trigger = evaluateTimeBasedTrigger(messages, options);
  if (!trigger) return messages;
  const { keepRecent } = trigger.config;
  const calls = new Map<string, string>();
  const completed: Array<{ index: number; partIndex: number; replacement: string }> = [];
  for (let i = 0; i < messages.length; i++) {
    const message = messages[i];
    if (!Array.isArray(message.content)) continue;
    for (let j = 0; j < message.content.length; j++) {
      const part = message.content[j];
      if (part.type === 'tool-call') calls.set(part.toolCallId, part.toolName);
      else if (part.type === 'tool-result' && message.role === 'tool' &&
        calls.get(part.toolCallId) === part.toolName && ELIGIBLE_TOOLS.has(part.toolName) &&
        (part.output.type === 'text' || part.output.type === 'json')) {
        calls.delete(part.toolCallId);
        let replacement = MICROCOMPACT_MARKER;
        if (part.output.type === 'text') {
          if (part.output.value.length < minChars || part.output.value.startsWith(MICROCOMPACT_MARKER)) continue;
        } else {
          // Core receipts use JSON ToolResult envelopes, not text blocks.
          // Only compact proven successful text-producing tool results; never
          // discard error details, image payloads, or unknown structured data.
          const value = part.output.value;
          if (!isJsonRecord(value) || value.error || !isJsonRecord(value.data)) continue;
          const data = value.data;
          if (data.mediaType || data.mimeType || data.image || data.checkpointId) continue;
          if (isJsonRecord(value.persistedOutput) &&
              typeof value.persistedOutput.filepath === 'string' && typeof value.persistedOutput.digest === 'string' &&
              typeof value.persistedOutput.originalSize === 'number') {
            replacement += '\nPersisted output: ' + JSON.stringify(value.persistedOutput);
          } else if (!['stdout', 'content', 'output', 'text', 'message', 'matches', 'files'].some(key => typeof data[key] === 'string' || Array.isArray(data[key]))) continue;
          if (JSON.stringify(projectToolResultValue(value)).length < minChars) continue;
        }
        completed.push({ index: i, partIndex: j, replacement });
      }
    }
  }
  if (completed.length <= keepRecent) return messages;
  const toClear = new Map(completed.slice(0, completed.length - keepRecent)
    .map(item => [`${item.index}:${item.partIndex}`, item.replacement]));
  return messages.map((message, i) => {
    if (message.role !== 'tool' || !Array.isArray(message.content)) return message;
    if (!message.content.some((_, j) => toClear.has(`${i}:${j}`))) return message;
    return {
      ...message,
      content: message.content.map((part, j) => {
        if (!toClear.has(`${i}:${j}`) || part.type !== 'tool-result') return part;
        return { ...part, output: { type: 'text' as const, value: toClear.get(`${i}:${j}`)! } };
      }),
    };
  });
}
