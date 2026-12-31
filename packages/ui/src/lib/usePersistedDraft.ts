'use client';

import { useEffect, useRef, useState } from 'react';
import {
  draftStorageKey,
  parseDraft,
  serializeDraft,
  type PersistedDraft,
} from './notification-reliability';

/**
 * Per-session composer draft persistence
 * (docs/specs/notification-reliability.md §3): each scope (session,
 * new-session draft, side chat) keeps its own text + selected skill
 * in localStorage, surviving refresh and app restart. A null scope
 * (incognito) never touches storage. Switching scope loads that
 * scope's draft instead of carrying text across conversations.
 * Storage failures degrade to memory-only without interrupting
 * typing.
 */
export function usePersistedDraft(input: {
  scope: string | null;
  text: string;
  setText: (text: string) => void;
  skill: { name: string; provider: string } | null;
  setSkill: (skill: { name: string; provider: string } | null) => void;
}): void {
  const { scope, text, setText, skill, setSkill } = input;
  const loadedScopeRef = useRef<string | null | undefined>(undefined);
  // State (not just the ref) so the save effect of the mount commit
  // cannot erase the stored draft before the load lands.
  const [loadedScope, setLoadedScope] =
    useState<string | null | undefined>(undefined);
  const settersRef = useRef({ setText, setSkill });
  settersRef.current = { setText, setSkill };

  // Load on scope change (including first mount). The previous
  // scope's draft was already saved by the save effect below on
  // every keystroke, so switching never loses it.
  useEffect(() => {
    if (loadedScopeRef.current === scope) return;
    loadedScopeRef.current = scope;
    setLoadedScope(scope);
    if (!scope) {
      settersRef.current.setText('');
      settersRef.current.setSkill(null);
      return;
    }
    let draft: PersistedDraft | null = null;
    try {
      draft = parseDraft(
        localStorage.getItem(draftStorageKey(scope)), Date.now());
      if (!draft) localStorage.removeItem(draftStorageKey(scope));
    } catch { /* storage unavailable: memory-only draft */ }
    settersRef.current.setText(draft?.text ?? '');
    settersRef.current.setSkill(draft?.skill ?? null);
  }, [scope]);

  useEffect(() => {
    if (!scope || loadedScope !== scope) return;
    try {
      const serialized = serializeDraft(
        { text, skill: skill
          ? { name: skill.name, provider: skill.provider } : null },
        Date.now());
      if (serialized) {
        localStorage.setItem(draftStorageKey(scope), serialized);
      } else {
        localStorage.removeItem(draftStorageKey(scope));
      }
    } catch { /* quota / privacy mode: keep typing, memory-only */ }
  }, [scope, loadedScope, text, skill]);
}

/** Move a draft to a new scope (draft → first session) and clear
 * the old slot so the next new-session draft starts empty. */
export function migratePersistedDraft(
  fromScope: string, toScope: string,
): void {
  if (fromScope === toScope) return;
  try {
    const raw = localStorage.getItem(draftStorageKey(fromScope));
    if (raw && !localStorage.getItem(draftStorageKey(toScope))) {
      localStorage.setItem(draftStorageKey(toScope), raw);
    }
    localStorage.removeItem(draftStorageKey(fromScope));
  } catch { /* storage unavailable */ }
}
