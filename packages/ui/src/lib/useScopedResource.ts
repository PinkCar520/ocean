import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react';
import { createScopedResource, resourceArray, type ResourceSnapshot } from './scoped-resource';
import type { api } from './api-client';

export function useScopedResource<T>(resource: ReturnType<typeof createScopedResource<T>>, client: typeof api, scope: string, path: string, initial?: T[]) {
  const entry = useMemo(() => resource.get(client, scope), [resource, client, scope]);
  const serverSnapshot = useMemo<ResourceSnapshot<T>>(() => ({ data: initial ?? [], isLoading: initial === undefined, loaded: initial !== undefined }), [initial]);
  const snapshot = useSyncExternalStore(entry.subscribe, entry.getSnapshot, () => serverSnapshot);
  const fetcher = useCallback(async () => resourceArray<T>(await client.get<unknown>(path)), [client, path]);
  useEffect(() => {
    if (initial !== undefined) entry.seed(initial);
    else void entry.load(fetcher);
  }, [entry, initial, fetcher]);
  const refresh = useCallback(() => entry.load(fetcher, true), [entry, fetcher]);
  return { data: snapshot.loaded ? snapshot.data : initial ?? snapshot.data, isLoading: snapshot.isLoading && initial === undefined, refresh };
}
