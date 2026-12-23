import { describe, expect, it, vi } from 'vitest';
import { parseServerTodoResponse, reportTodoMeasurement, sessionTodoPath } from './useServerTodo';

const todo = {
  runId: 'run-1', sessionId: 's', runStatus: 'running',
  snapshot: {
    version: 1, source: 'plan', revision: 0, toolCallsSinceUpdate: 0, closed: false,
    steps: [{ id: 'step-1', title: '修复代码', dependsOn: [], doneWhen: { kind: 'artifact' }, status: 'pending' }],
  },
};

describe('server todo client', () => {
  it('parses the server projection and rejects malformed payloads', () => {
    expect(parseServerTodoResponse({ todo })?.runId).toBe('run-1');
    expect(parseServerTodoResponse({ todo: null })).toBeNull();
    expect(parseServerTodoResponse({ todo: { runId: 1 } })).toBeNull();
    expect(parseServerTodoResponse(null)).toBeNull();
  });

  it('reports cloud measurement without a client record (server computes)', async () => {
    const client = { get: vi.fn(), post: vi.fn().mockResolvedValue({ recorded: true }) };
    await reportTodoMeasurement(client as never, 's 1');
    expect(client.post).toHaveBeenCalledWith('/api/chat/sessions/s%201/todo/measurement', {});
    expect(sessionTodoPath('s')).toBe('/api/chat/sessions/s/todo');
  });

  it('reports local measurement with the validated record', async () => {
    const client = { get: vi.fn(), post: vi.fn().mockResolvedValue({ recorded: true }) };
    const record = {
      at: 1, source: 'plan' as const, revision: 0, total: 0, completed: 0, failed: 0,
      interrupted: 0, pendingConfirmation: 0, pending: 0, steps: [],
    };
    await reportTodoMeasurement(client as never, 's', record);
    expect(client.post).toHaveBeenCalledWith(
      '/api/chat/sessions/s/todo/measurement', { measurement: record });
  });
});
