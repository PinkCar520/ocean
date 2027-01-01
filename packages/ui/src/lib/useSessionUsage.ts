'use client';

import { useEffect, useState } from 'react';
import type { SessionTokenUsage } from '../components/chat/TokenUsageIndicators';
import { api } from './api-client';
import { wireModelId } from './model-selection';
export function sessionUsagePath(sessionId: string | null, modelId: string, leafId: string | null) {
  if (!sessionId) return null;
  // Auto omits modelId: the server prices each call by the model that
  // actually served it and takes context from the latest call.
  const wire = wireModelId(modelId);
  const query = new URLSearchParams(wire ? { modelId: wire } : {});
  if (leafId) query.set('leafId', leafId);
  return '/api/chat/sessions/' + encodeURIComponent(sessionId) + '/usage?' + query;
}
export function useSessionUsage(sessionId: string | null, modelId: string, leafId: string | null, token: string | null, isLoading: boolean, client: Pick<typeof api, 'get'> = api, enabled = true) {
  // Source gate (docs/specs/session-reliability.md §6): a local-only
  // or not-yet-classified session never reads server usage.
  const path = enabled ? sessionUsagePath(sessionId, modelId, leafId) : null;
  const [snapshot, setSnapshot] = useState<{ path: string; token: string; usage: SessionTokenUsage }>();
  useEffect(() => {
    if (!path || !token) return;
    let active = true;
    let pending = false;
    const refresh = async () => {
      if (pending) return;
      pending = true;
      try {
        const usage = await client.get<SessionTokenUsage>(path);
        if (active) setSnapshot({ path, token, usage });
      } catch {
        if (active) setSnapshot(undefined);
      } finally { pending = false; }
    };
    void refresh();
    const timer = isLoading ? setInterval(refresh, 2500) : undefined;
    return () => { active = false; clearInterval(timer); };
  }, [path, token, isLoading, client]);
  return path ? token && snapshot?.path === path && snapshot.token === token ? snapshot.usage : null : undefined;
}
