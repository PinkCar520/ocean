'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';

/** Web-only route and navigation-state adapter for the shared ChatSession. */
export function useWorkspaceNavigation(sessionIdFromUrl?: string, initialTab?: string) {
  const router = useRouter();
  const pathname = usePathname();
  const routeSessionId = pathname.match(/^\/app\/chat\/([^/]+)$/)?.[1];
  const routeProjectId = pathname.match(/^\/app\/projects\/([^/]+)$/)?.[1];
  const activeSessionId = sessionIdFromUrl ?? routeSessionId;
  const activeTab = initialTab ?? (
    pathname.startsWith('/app/chats') ? 'all_chats'
      : pathname.startsWith('/app/skills/studio') ? 'skill_studio'
        : pathname.startsWith('/app/skills') ? 'library'
          : pathname.startsWith('/app/projects') ? 'projects'
            : pathname.startsWith('/app/workflows') ? 'workflows'
              : 'chat'
  );
  const navigationStateKey = `ocean_navigation_state:${pathname}`;
  const [navigationState, setNavigationState] = useState<unknown>(undefined);
  useEffect(() => {
    const value = sessionStorage.getItem(navigationStateKey);
    if (!value) return;
    try { setNavigationState(JSON.parse(value)); } catch { setNavigationState(undefined); }
  }, [navigationStateKey]);
  const navigate = useCallback((path: string, options?: { replace?: boolean; state?: unknown }) => {
    const nextPath = path === '/chat' || path.startsWith('/chat/')
      ? `/app${path}`
      : path;
    if (options?.state !== undefined) {
      sessionStorage.setItem(`ocean_navigation_state:${nextPath}`, JSON.stringify(options.state));
    }
    setNavigationState(options?.state);
    if (options?.replace) router.replace(nextPath);
    else router.push(nextPath);
  }, [router]);
  const navigation = useMemo(() => ({
    navigate,
    pathname,
    state: navigationState,
    key: `${pathname}:${activeSessionId ?? 'new'}`,
    clearState: () => {
      sessionStorage.removeItem(navigationStateKey);
      setNavigationState(undefined);
    },
  }), [navigate, navigationState, navigationStateKey, pathname, activeSessionId]);
  return { activeSessionId, routeProjectId, activeTab, navigate, navigation };
}
