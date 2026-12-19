import { describe, expect, it, vi } from 'vitest';
import { cardActionToEvent, dispatchUiAction } from './ui-action';

describe('cardActionToEvent', () => {
  it('maps task_plan confirm to the message channel, not a magic prefix', () => {
    const event = cardActionToEvent('task_plan', 'plan-1', { confirmed: true });
    expect(event?.channel).toBe('message');
    expect(event && 'content' in event ? event.content : '').not.toMatch(
      /APPROVE:|REJECT:/,
    );
  });

  it('maps task_plan cancel to the message channel', () => {
    const event = cardActionToEvent('task_plan', 'plan-1', { confirmed: false });
    expect(event?.channel).toBe('message');
  });

  it('returns null for actions with no live handler', () => {
    expect(cardActionToEvent('diff_viewer', 'apply_diff', {})).toBeNull();
    expect(cardActionToEvent('pipeline_card', 'view_logs', {})).toBeNull();
  });
});

describe('dispatchUiAction', () => {
  it('routes each channel to its handler', async () => {
    const handlers = {
      onToolCall: vi.fn(async () => ({ ok: true })),
      onContextUpdate: vi.fn(),
      onMessage: vi.fn(),
    };
    await expect(
      dispatchUiAction(
        {
          channel: 'tool_call',
          actionId: 'a1',
          serverId: 'counter',
          toolName: 'increment',
          arguments: {},
        },
        handlers,
      ),
    ).resolves.toEqual({ ok: true });
    await dispatchUiAction(
      { channel: 'context_update', actionId: 'a2', content: { n: 1 } },
      handlers,
    );
    await dispatchUiAction(
      { channel: 'message', actionId: 'a3', content: '继续' },
      handlers,
    );
    expect(handlers.onToolCall).toHaveBeenCalledOnce();
    expect(handlers.onContextUpdate).toHaveBeenCalledOnce();
    expect(handlers.onMessage).toHaveBeenCalledOnce();
  });
});
