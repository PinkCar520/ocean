/**
 * Generative-UI action return channels.
 *
 * Three channels, kept separate (benchmark: OpenAI/Anthropic MCP Apps):
 * - tool_call: deterministic structured call, server returns the
 *   authoritative result; the UI re-renders from it.
 * - context_update: overwrite-style state sync for the model; no reply.
 * - message: only when the model must decide what happens next.
 *
 * Actions are never disguised as user messages with magic prefixes
 * (the old APPROVE:<id> pattern); a message-channel action carries a
 * structured, human-readable decision the model reads as content.
 */
export type UiActionEvent =
  | {
      channel: 'tool_call';
      actionId: string;
      serverId: string;
      toolName: string;
      arguments: Record<string, unknown>;
    }
  | { channel: 'context_update'; actionId: string; content: unknown }
  | { channel: 'message'; actionId: string; content: string };

export interface UiActionHandlers {
  onToolCall: (
    event: Extract<UiActionEvent, { channel: 'tool_call' }>,
  ) => Promise<unknown>;
  onContextUpdate: (
    event: Extract<UiActionEvent, { channel: 'context_update' }>,
  ) => void;
  onMessage: (
    event: Extract<UiActionEvent, { channel: 'message' }>,
  ) => void;
}

export async function dispatchUiAction(
  event: UiActionEvent,
  handlers: UiActionHandlers,
): Promise<unknown> {
  switch (event.channel) {
    case 'tool_call':
      return handlers.onToolCall(event);
    case 'context_update':
      handlers.onContextUpdate(event);
      return undefined;
    case 'message':
      handlers.onMessage(event);
      return undefined;
  }
}

/**
 * Map a first-party card button to an action event. Returns null for
 * actions with no live handler so the caller can surface that instead
 * of silently doing nothing (dead buttons are removed, not ignored).
 */
export function cardActionToEvent(
  uiType: string,
  actionId: string,
  payload: unknown,
): UiActionEvent | null {
  if (uiType === 'task_plan') {
    const confirmed =
      typeof payload === 'object' &&
      payload !== null &&
      (payload as { confirmed?: unknown }).confirmed === true;
    return {
      channel: 'message',
      actionId,
      content: confirmed
        ? '我确认执行这个计划，请按计划继续。'
        : '我取消这个计划，请不要执行，并询问我下一步想怎么做。',
    };
  }
  return null;
}
