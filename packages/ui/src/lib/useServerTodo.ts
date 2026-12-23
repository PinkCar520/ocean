'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  measurementRecord, serverTodoSchema,
  type ServerTodo, type TodoMeasurementRecord, type TodoSnapshot,
} from '@ocean/contracts';
import { api } from './api-client';

type TodoClient = Pick<typeof api, 'get' | 'post'>;

export function sessionTodoPath(sessionId: string): string {
  return '/api/chat/sessions/' + encodeURIComponent(sessionId) + '/todo';
}

export function parseServerTodoResponse(value: unknown): ServerTodo | null {
  const todo = (value as { todo?: unknown } | null)?.todo;
  if (todo === null || todo === undefined) return null;
  const parsed = serverTodoSchema.safeParse(todo);
  return parsed.success ? parsed.data : null;
}

/**
 * Report a closed todo measurement to the Gateway (A9). Cloud sessions send
 * no record: the server computes it from its derived snapshot. Local
 * sessions send their locally projected record for validation + storage.
 * Measurement must never break chat, so failures are swallowed by callers.
 */
export async function reportTodoMeasurement(
  client: TodoClient, sessionId: string, record?: TodoMeasurementRecord,
): Promise<void> {
  await client.post(sessionTodoPath(sessionId) + '/measurement',
    record ? { measurement: record } : {});
}

export function localMeasurementRecord(snapshot: TodoSnapshot): TodoMeasurementRecord {
  return measurementRecord(snapshot, Date.now());
}

/**
 * A9: cloud todo is server-owned. The Gateway produces the declaration
 * (approved plan / AGP) and derives status from RunStep evidence; this hook
 * only renders the projection, confirms pending steps, and reports the
 * closed snapshot for measurement. Desktop-local sessions keep the local
 * projection (no Gateway Run exists for them).
 */
export function useServerTodo(options: {
  sessionId: string | null;
  token: string | null;
  enabled: boolean;
  active: boolean;
  client?: TodoClient;
}) {
  const { sessionId, token, enabled, active } = options;
  const client = options.client ?? api;
  const [todo, setTodo] = useState<ServerTodo | null>(null);
  const measuredRef = useRef<string>('');

  const refresh = useCallback(async () => {
    if (!sessionId || !token || !enabled) return;
    try {
      const value = await client.get<unknown>(sessionTodoPath(sessionId));
      setTodo(parseServerTodoResponse(value));
    } catch {
      setTodo(null);
    }
  }, [sessionId, token, enabled, client]);

  useEffect(() => {
    setTodo(null);
    measuredRef.current = '';
    if (!sessionId || !token || !enabled) return;
    void refresh();
    if (!active) return;
    const timer = setInterval(() => void refresh(), 2000);
    return () => clearInterval(timer);
  }, [sessionId, token, enabled, active, refresh]);

  useEffect(() => {
    if (!sessionId || !todo?.snapshot.closed) return;
    const key = todo.runId + ':' + todo.snapshot.steps.map(s => s.status).join(',');
    if (measuredRef.current === key) return;
    measuredRef.current = key;
    void reportTodoMeasurement(client, sessionId).catch(() => undefined);
  }, [sessionId, todo, client]);

  const confirmStep = useCallback(async (stepId: string) => {
    if (!sessionId) return;
    try {
      const value = await client.post<unknown>(
        sessionTodoPath(sessionId) + '/confirm', { stepId });
      const next = parseServerTodoResponse(value);
      if (next) setTodo(next);
      else void refresh();
    } catch {
      void refresh();
    }
  }, [sessionId, client, refresh]);

  return { todo, snapshot: todo?.snapshot ?? null, confirmStep, refresh };
}
