'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { MAX_QUEUED_MESSAGES } from './composer';

export interface QueuedSend {
  id: string;
  label: string;
  /** Runs the send. Resolves true when the turn was accepted;
   *  false keeps the entry at the head of the queue, marked
   *  failed, until the user retries or cancels it — a queued
   *  message is never silently dropped. */
  run: () => Promise<boolean>;
  status: 'waiting' | 'failed';
  /** Local entries may drain while the browser is offline. */
  offlineOk?: boolean;
}

/**
 * Send queue behind a running turn (docs/architecture/
 * composer-message-flow.md): submitting while a turn runs enqueues
 * a snapshot instead of refusing the input. Entries are visible,
 * cancellable, and drain in order once the surface is idle. One
 * queue per conversation surface (main chat, each side chat).
 *
 * `scopeKey` names the conversation the queue belongs to. Entries
 * are kept per scope: switching conversations never drains one
 * conversation's queue into another, and switching back shows the
 * retained entries again. The caller keeps the same scope across
 * the draft-to-first-send transition so a queued draft send is
 * not stranded under the draft scope.
 */
export function useSendQueue(
  busy: boolean, scopeKey = 'default', migrateFrom?: string | null,
  /** Paused (offline): entries wait visibly and drain on resume
   * instead of failing one by one (notification-reliability §2). */
  paused = false,
) {
  const queuesRef = useRef(new Map<string, QueuedSend[]>());
  const [items, setItems] = useState<QueuedSend[]>(
    () => queuesRef.current.get(scopeKey) ?? []);
  const drainingRef = useRef(false);
  const scopeRef = useRef(scopeKey);
  scopeRef.current = scopeKey;
  const [drainTick, setDrainTick] = useState(0);

  const commit = useCallback((scope: string, next: QueuedSend[]) => {
    queuesRef.current.set(scope, next);
    if (scopeRef.current === scope) setItems(next);
  }, []);

  // Switching scope shows that conversation's retained queue.
  // The draft-to-first-send transition migrates the draft queue
  // under the new session scope so switching away and back
  // still finds it.
  useEffect(() => {
    if (migrateFrom && migrateFrom !== scopeKey
        && queuesRef.current.has(migrateFrom)
        && !(queuesRef.current.get(scopeKey)?.length)) {
      queuesRef.current.set(
        scopeKey, queuesRef.current.get(migrateFrom) ?? []);
      queuesRef.current.delete(migrateFrom);
    }
    setItems(queuesRef.current.get(scopeKey) ?? []);
    setDrainTick((tick) => tick + 1);
  }, [scopeKey, migrateFrom]);

  /** Returns false when the queue is full; the caller keeps the
   *  draft in the composer and says so instead of eating it. */
  const enqueue = useCallback((
    label: string, run: () => Promise<boolean>,
    options?: { offlineOk?: boolean },
  ): boolean => {
    const scope = scopeRef.current;
    const current = queuesRef.current.get(scope) ?? [];
    if (current.length >= MAX_QUEUED_MESSAGES) return false;
    commit(scope, [...current, {
      id: `queued-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      label, run, status: 'waiting', offlineOk: options?.offlineOk,
    }]);
    return true;
  }, [commit]);

  const cancel = useCallback((id: string) => {
    const scope = scopeRef.current;
    commit(scope, (queuesRef.current.get(scope) ?? [])
      .filter((item) => item.id !== id));
  }, [commit]);

  const retry = useCallback((id: string) => {
    const scope = scopeRef.current;
    commit(scope, (queuesRef.current.get(scope) ?? [])
      .map((item) => item.id === id
        ? { ...item, status: 'waiting' as const } : item));
    setDrainTick((tick) => tick + 1);
  }, [commit]);

  useEffect(() => {
    if (busy || drainingRef.current) return;
    const scope = scopeKey;
    const head = (queuesRef.current.get(scope) ?? [])[0];
    if (!head || head.status === 'failed') return;
    if (paused && !head.offlineOk) return;
    drainingRef.current = true;
    commit(scope, (queuesRef.current.get(scope) ?? []).slice(1));
    void head.run()
      .then((sent) => {
        if (!sent) {
          // Back to the head of its own conversation's queue,
          // marked failed — even if the user switched away while
          // it ran, it never lands in another conversation.
          commit(scope, [{ ...head, status: 'failed' as const },
            ...(queuesRef.current.get(scope) ?? [])]);
        }
      })
      .catch(() => {
        commit(scope, [{ ...head, status: 'failed' as const },
          ...(queuesRef.current.get(scope) ?? [])]);
      })
      .finally(() => {
        drainingRef.current = false;
        setDrainTick((tick) => tick + 1);
      });
  }, [busy, paused, items, drainTick, commit, scopeKey]);

  return { items, enqueue, cancel, retry };
}
