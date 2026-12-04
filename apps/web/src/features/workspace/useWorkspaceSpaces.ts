'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { ChatTransport } from '@ocean/ui/chat';
export interface SpaceOption {
  id: string;
  name: string;
  type: string;
  icon?: string | null;
  role?: string;
}

export type SpaceView = 'work' | 'life';

/** Web workspace space selection and identity-scoped resource loading. */
export function useWorkspaceSpaces({ client, token, navigate }: {
  client: ChatTransport['api'];
  token: string | null;
  navigate: (path: string) => void;
}) {
  // ── Phase 6：Space 切换与当前身份（顶部居中「工作 | 生活」Tab，主区保持原空间投影逻辑） ──
  const [activeSpaceId, setActiveSpaceId] = useState<string>('work');
  const [spacePreferenceHydrated, setSpacePreferenceHydrated] = useState(false);
  useEffect(() => {
    let saved = 'work';
    try { saved = localStorage.getItem('ocean_active_space') ?? 'work'; } catch { /* Storage may be unavailable. */ }
    setActiveSpaceId(saved === 'code' ? 'work' : saved);
    setSpacePreferenceHydrated(true);
  }, []);
  const [spaces, setSpaces] = useState<SpaceOption[]>([]);

  useEffect(() => {
    if (!spacePreferenceHydrated) return;
    try { localStorage.setItem('ocean_active_space', activeSpaceId); } catch { /* Storage may be unavailable. */ }
  }, [activeSpaceId, spacePreferenceHydrated]);

  const createRequest = useRef<AbortController | null>(null);
  useEffect(() => () => createRequest.current?.abort(), [client, token]);

  // 首次切换到生活时创建 Life Space
  const handleCreateLifeSpace = useCallback(async () => {
    if (!token) return;
    createRequest.current?.abort();
    const controller = new AbortController();
    createRequest.current = controller;
    try {
      const life = await client.post<any>('/api/spaces/life', {}, { signal: controller.signal });
      if (!controller.signal.aborted && life?.data?.id) {
        setSpaces((prev) =>
          prev.some((sp) => sp.id === life.data.id)
            ? prev
            : [...prev, { id: life.data.id, name: '生活空间', type: 'life', role: 'owner' }],
        );
        setActiveSpaceId(life.data.id);
      }
    } catch (err) {
      if (!controller.signal.aborted) console.error('[Space] failed to create life space:', err);
    } finally {
      if (createRequest.current === controller) createRequest.current = null;
    }
  }, [client, token]);

  // 加载可用 Space 列表；缺省 Work 兜底；当前 Space 不存在时创建 Life
  useEffect(() => {
    if (!token || !spacePreferenceHydrated) return;
    let cancelled = false;
    const controller = new AbortController();
    (async () => {
      try {
        const json = await client.get<any>('/api/spaces', { signal: controller.signal });
        const list: SpaceOption[] = Array.isArray(json?.data)
          ? json.data.filter((space: SpaceOption) => space.type !== 'code')
          : [];
        if (cancelled) return;
        setSpaces(list);
        const hasActive = list.some((sp) => sp.id === activeSpaceId);
        const work = list.find(space => space.type === 'work');
        if (!hasActive && work && work.id !== 'work') {
          setActiveSpaceId(work.id);
        } else if (!hasActive && activeSpaceId !== 'work') {
          const life = await client.post<any>('/api/spaces/life', {}, { signal: controller.signal });
          if (!cancelled && life?.data?.id) {
            setSpaces((prev) =>
              prev.some((sp) => sp.id === life.data.id)
                ? prev
                : [...prev, { id: life.data.id, name: '生活空间', type: 'life', role: 'owner' }],
            );
          }
        }
      } catch (err) {
        if (!cancelled) console.error('[Space] failed to load spaces:', err);
      }
    })();
    return () => { cancelled = true; controller.abort(); };
  }, [activeSpaceId, client, token, spacePreferenceHydrated]);

  // 顶部标签切换（工作 | 生活）
  const handleSpaceViewChange = useCallback((view: SpaceView) => {
    if (view === 'work') {
      createRequest.current?.abort();
      setActiveSpaceId(spaces.find(space => space.type === 'work')?.id ?? 'work');
    } else {
      // life：有 Life Space 直接切，否则创建
      const life = spaces.find((sp) => sp.type === 'life');
      if (life) {
        createRequest.current?.abort();
        setActiveSpaceId(life.id);
      } else {
        void handleCreateLifeSpace();
      }
    }
    navigate('/app');
  }, [spaces, handleCreateLifeSpace, navigate]);

  return { activeSpaceId, handleSpaceViewChange };
}
