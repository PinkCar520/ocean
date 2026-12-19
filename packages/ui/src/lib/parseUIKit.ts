import {
  GENERATIVE_UI_TYPES,
  UI_PROTOCOL_VERSION,
  uiKitSchema,
  type UIKit,
} from '@ocean/contracts';

/**
 * Degradation classification for generative UI payloads. The fallback UI
 * shows only the type and reason — never the raw payload, which may carry
 * sensitive tool output.
 */
export type ParsedUIKit =
  | { status: 'known'; value: UIKit }
  | { status: 'unknown_type'; uiType: string }
  | { status: 'unsupported_version'; uiType: string; version: unknown }
  | { status: 'invalid_payload'; uiType?: string };

export function parseUIKit(value: unknown): ParsedUIKit {
  if (typeof value !== 'object' || value === null) {
    return { status: 'invalid_payload' };
  }
  const { uiType, version } = value as { uiType?: unknown; version?: unknown };
  if (typeof uiType !== 'string') {
    return { status: 'invalid_payload' };
  }
  // System types (approval_card, elicitation) land here too: they are not
  // generative protocol types and must never render from a ui payload.
  if (!(GENERATIVE_UI_TYPES as readonly string[]).includes(uiType)) {
    return { status: 'unknown_type', uiType };
  }
  if (version !== UI_PROTOCOL_VERSION) {
    return { status: 'unsupported_version', uiType, version };
  }
  const result = uiKitSchema.safeParse(value);
  return result.success
    ? { status: 'known', value: result.data }
    : { status: 'invalid_payload', uiType };
}
