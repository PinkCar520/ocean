import { describe, expect, it, vi } from 'vitest';
import { createScopedResource, resourceArray } from './scoped-resource';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
describe('scoped resource', () => {
  it('deduplicates concurrent requests and broadcasts to active consumers', async () => {
    const resource = createScopedResource<string>();
    const client = {};
    const entry = resource.get(client, 'account');
    const listener = vi.fn();
    const unsubscribe = entry.subscribe(listener);
    const pending = deferred<string[]>();
    const fetcher = vi.fn(() => pending.promise);
    const a = entry.load(fetcher);
    const b = resource.get(client, 'account').load(fetcher);
    expect(a).toBe(b);
    await Promise.resolve();
    expect(fetcher).toHaveBeenCalledTimes(1);
    pending.resolve(['one']);
    await a;
    expect(entry.getSnapshot()).toEqual({ data: ['one'], loaded: true, isLoading: false });
    expect(listener).toHaveBeenCalledTimes(2);
    unsubscribe();
    await entry.load(async () => ['two'], true);
    expect(listener).toHaveBeenCalledTimes(2);
    expect(entry.getSnapshot().data).toEqual(['two']);
  });
  it('never shares entries between different clients or account scopes', async () => {
    const resource = createScopedResource<string>();
    const client = {};
    const alice = resource.get(client, 'alice');
    const bob = resource.get(client, 'bob');
    const secondHost = resource.get({}, 'alice');
    const old = deferred<string[]>();
    const pending = alice.load(() => old.promise);
    expect(bob.getSnapshot().data).toEqual([]);
    expect(secondHost.getSnapshot().data).toEqual([]);
    await bob.load(async () => ['bob-only']);
    await secondHost.load(async () => ['host-only']);
    old.resolve(['alice-only']);
    await pending;
    expect(alice.getSnapshot().data).toEqual(['alice-only']);
    expect(bob.getSnapshot().data).toEqual(['bob-only']);
    expect(secondHost.getSnapshot().data).toEqual(['host-only']);
  });
  it('does not let an older request replace a newer seed or pending refresh', async () => {
    const entry = createScopedResource<string>().get({}, 'account');
    const first = deferred<string[]>();
    const second = deferred<string[]>();
    const old = entry.load(() => first.promise);
    entry.seed(['server']);
    const fresh = entry.load(() => second.promise, true);
    first.resolve(['stale']);
    await old;
    expect(entry.getSnapshot()).toEqual({ data: ['server'], loaded: true, isLoading: true });
    expect(entry.load(async () => ['duplicate'], true)).toBe(fresh);
    second.resolve(['fresh']);
    await fresh;
    expect(entry.getSnapshot().data).toEqual(['fresh']);
  });
  it('preserves cached data on failure and permits retry', async () => {
    const entry = createScopedResource<string>().get({}, 'account');
    entry.seed(['cached']);
    await entry.load(async () => { throw new Error('offline'); }, true);
    expect(entry.getSnapshot()).toEqual({ data: ['cached'], loaded: true, isLoading: false });
    await entry.load(async () => ['retried'], true);
    expect(entry.getSnapshot().data).toEqual(['retried']);
  });
  it('accepts raw or wrapped lists but never treats malformed responses as lists', () => {
    expect(resourceArray(['a'])).toEqual(['a']);
    expect(resourceArray({ data: ['b'] })).toEqual(['b']);
    expect(resourceArray({ data: {} })).toEqual([]);
  });
});
