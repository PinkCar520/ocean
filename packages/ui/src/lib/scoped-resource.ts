export type ResourceSnapshot<T> = { data: T[]; isLoading: boolean; loaded: boolean };
export function createScopedResource<T>() {
  const clients = new WeakMap<object, Map<string, ReturnType<typeof createEntry>>>();
  function createEntry() {
    let snapshot: ResourceSnapshot<T> = { data: [], isLoading: true, loaded: false };
    let pending: Promise<void> | undefined;
    let revision = 0;
    const listeners = new Set<() => void>();
    const publish = (next: ResourceSnapshot<T>) => {
      snapshot = next;
      listeners.forEach(listener => listener());
    };
    return {
      getSnapshot: () => snapshot,
      subscribe(listener: () => void) {
        listeners.add(listener);
        return () => { listeners.delete(listener); };
      },
      seed(data: T[]) {
        revision++;
        pending = undefined;
        publish({ data, isLoading: false, loaded: true });
      },
      load(fetcher: () => Promise<T[]>, refresh = false): Promise<void> {
        if (pending) return pending;
        if (snapshot.loaded && !refresh) return Promise.resolve();
        const current = ++revision;
        publish({ ...snapshot, isLoading: true });
        pending = Promise.resolve().then(fetcher).then(data => {
          if (current === revision) publish({ data, loaded: true, isLoading: false });
        }, () => {
          if (current === revision) publish({ ...snapshot, isLoading: false });
        }).finally(() => {
          if (current === revision) pending = undefined;
        });
        return pending;
      },
    };
  }
  return {
    get(client: object, scope: string) {
      let scopes = clients.get(client);
      if (!scopes) { scopes = new Map(); clients.set(client, scopes); }
      let entry = scopes.get(scope);
      if (!entry) { entry = createEntry(); scopes.set(scope, entry); }
      return entry;
    },
  };
}
export function resourceArray<T>(value: unknown): T[] {
  if (Array.isArray(value)) return value as T[];
  if (value && typeof value === 'object' && 'data' in value && Array.isArray(value.data)) return value.data as T[];
  return [];
}
