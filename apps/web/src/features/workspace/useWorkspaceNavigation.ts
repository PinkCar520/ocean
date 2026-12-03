'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { normalizeWorkspacePath, resolveWorkspaceRoute, workspaceNavigationKey } from './routes';

/** Web-only route and navigation-state adapter for the shared ChatSession. */
export function useWorkspaceNavigation(sessionIdFromUrl?: string, initialTab?: string) {
  const router = useRouter();
  const pathname = usePathname();
  const { activeSessionId, routeProjectId, activeTab } = resolveWorkspaceRoute(pathname, sessionIdFromUrl, initialTab);
  const navigationStateKey = workspaceNavigationKey(pathname);
  const [storedNavigation, setStoredNavigation] = useState<{ key: string; value: unknown }>();
  const navigationState = storedNavigation?.key === navigationStateKey ? storedNavigation.value : undefined;
  useEffect(() => {
    let value: unknown;
    try {
      const raw = sessionStorage.getItem(navigationStateKey);
      value = raw ? JSON.parse(raw) : undefined;
    } catch { value = undefined; }
    setStoredNavigation({ key: navigationStateKey, value });
  }, [navigationStateKey]);
  const navigate = useCallback((path: string, options?: { replace?: boolean; state?: unknown }) => {
    const nextPath = normalizeWorkspacePath(path);
    const key = workspaceNavigationKey(nextPath);
    try {
      if (options?.state !== undefined) sessionStorage.setItem(key, JSON.stringify(options.state));
      else sessionStorage.removeItem(key);
    } catch { /* Navigation must still work without storage. */ }
    setStoredNavigation({ key, value: options?.state });
    if (options?.replace) router.replace(nextPath);
    else router.push(nextPath);
  }, [router]);
  const navigation = useMemo(() => ({
    navigate,
    pathname,
    state: navigationState,
    key: `${pathname}:${activeSessionId ?? 'new'}`,
    clearState: () => {
      try { sessionStorage.removeItem(navigationStateKey); } catch { /* Storage may be unavailable. */ }
      setStoredNavigation({ key: navigationStateKey, value: undefined });
    },
  }), [navigate, navigationState, navigationStateKey, pathname, activeSessionId]);
  return { activeSessionId, routeProjectId, activeTab, navigate, navigation };
}
