'use client';

import { useEffect, useState } from 'react';
import type { SessionTokenUsage } from '../components/chat/TokenUsageIndicators';
import { api } from './api-client';
export function sessionUsagePath(sessionId: string | null, modelId: string, leafId: string | null) {
  if (!sessionId) return null;
  const query = new URLSearchParams({ modelId });
  if (leafId) query.set('leafId', leafId);
  return '/api/chat/sessions/' + encodeURIComponent(sessionId) + '/usage?' + query;
}
export function useSessionUsage(sessionId: string | null, modelId: string, leafId: string | null, token: string | null, isLoading: boolean, client: Pick<typeof api, 'get'> = api) {
  const path = sessionUsagePath(sessionId, modelId, leafId);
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
