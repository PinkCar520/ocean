import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { draftStorageKey, serializeDraft } from './notification-reliability';
import {
  clearPersistedDraftIfMatches,
  persistedDraftMatchesSnapshot,
  writePersistedDraft,
} from './usePersistedDraft';

class MemoryStorage {
  private values = new Map<string, string>();
  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.values.set(key, value);
  }
  removeItem(key: string): void {
    this.values.delete(key);
  }
}

const sent = { text: 'first message', skill: null };

describe('first-send backup cleanup (§7)', () => {
  let storage: MemoryStorage;

  beforeEach(() => {
    storage = new MemoryStorage();
    (globalThis as any).localStorage = storage;
  });

  afterEach(() => {
    delete (globalThis as any).localStorage;
  });

  it('matches only the sent snapshot backup', () => {
    const stored = {
      text: 'first message', skill: null, savedAt: Date.now(),
    };
    expect(persistedDraftMatchesSnapshot(stored, sent)).toBe(true);
    // A draft typed during the first send overwrote the slot.
    expect(persistedDraftMatchesSnapshot(
      { ...stored, text: 'next draft' }, sent)).toBe(false);
    expect(persistedDraftMatchesSnapshot(
      { ...stored, skill: { name: 'review', provider: 'ocean' } },
      sent)).toBe(false);
    expect(persistedDraftMatchesSnapshot(null, sent)).toBe(false);
    expect(persistedDraftMatchesSnapshot(
      { text: 'first message', savedAt: Date.now(),
        skill: { name: 'review', provider: 'ocean' } },
      { text: 'first message',
        skill: { name: 'review', provider: 'ocean' } })).toBe(true);
  });

  it('clears the backup but keeps a newer draft copy', () => {
    storage.setItem(draftStorageKey('session-1'),
      serializeDraft(sent, Date.now())!);
    expect(clearPersistedDraftIfMatches('session-1', sent)).toBe(true);
    expect(storage.getItem(draftStorageKey('session-1'))).toBeNull();

    // Period new draft: success cleanup must not delete its copy.
    writePersistedDraft('session-1',
      { text: 'typed during send', skill: null });
    expect(clearPersistedDraftIfMatches('session-1', sent)).toBe(false);
    expect(storage.getItem(draftStorageKey('session-1')))
      .toContain('typed during send');
  });

  it('writePersistedDraft lands the latest draft, empty clears', () => {
    writePersistedDraft('session-1', {
      text: 'kept draft',
      skill: { name: 'review', provider: 'ocean' },
    });
    expect(storage.getItem(draftStorageKey('session-1')))
      .toContain('kept draft');
    writePersistedDraft('session-1', { text: '', skill: null });
    expect(storage.getItem(draftStorageKey('session-1'))).toBeNull();
    writePersistedDraft(null, { text: 'nowhere', skill: null });
    expect(clearPersistedDraftIfMatches(null, sent)).toBe(false);
  });
});
