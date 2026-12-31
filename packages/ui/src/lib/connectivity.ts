'use client';

import { useSyncExternalStore } from 'react';

/**
 * Browser connectivity (docs/specs/notification-reliability.md §2):
 * one online/offline source for banners, offline queueing and
 * probe skipping. Starts from navigator.onLine and follows the
 * online/offline events; a failed request never flips this state
 * on its own (a server outage is not the user's network).
 */

let online = typeof navigator === 'undefined' ? true : navigator.onLine;
const listeners = new Set<() => void>();
let listening = false;

function setOnline(next: boolean): void {
  if (next === online) return;
  online = next;
  for (const listener of listeners) listener();
}

function ensureListening(): void {
  if (listening || typeof window === 'undefined') return;
  listening = true;
  window.addEventListener('online', () => setOnline(true));
  window.addEventListener('offline', () => setOnline(false));
}

export function isOnline(): boolean {
  ensureListening();
  return online;
}

export function subscribeConnectivity(listener: () => void): () => void {
  ensureListening();
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useConnectivity(): boolean {
  return useSyncExternalStore(
    subscribeConnectivity, isOnline, () => true);
}
