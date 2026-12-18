import { describe, expect, it } from 'vitest';
import { cacheKeys, cloneFileStateCache, createFileStateCacheWithSizeLimit, mergeFileStateCaches } from '@ocean/local-tools/utils/fileStateCache.js';
import { join } from 'node:path';
const state = (content: string, timestamp = 1) => ({ content, timestamp, offset: undefined, limit: undefined });
describe('reference FileStateCache', () => {
  it('normalizes paths and evicts by recency and byte budget', () => {
    const cache = createFileStateCacheWithSizeLimit(2, 8);
    cache.set(join('a','b'), state('1234'));
    cache.set('other', state('5678'));
    expect(cache.get(join('a','c','..','b'))?.content).toBe('1234');
    cache.set('third', state('xy'));
    expect(cache.has('other')).toBe(false);
    expect(cache.calculatedSize).toBe(6);
    expect(cacheKeys(cache)).toHaveLength(2);
  });
  it('clones independently and merges newer timestamps only', () => {
    const first = createFileStateCacheWithSizeLimit(2, 100);
    first.set('a', state('old', 1));
    const second = cloneFileStateCache(first);
    second.set('a', state('new', 2));
    expect(first.get('a')?.content).toBe('old');
    expect(mergeFileStateCaches(first, second).get('a')?.content).toBe('new');
    expect(mergeFileStateCaches(second, first).get('a')?.content).toBe('new');
  });
});
