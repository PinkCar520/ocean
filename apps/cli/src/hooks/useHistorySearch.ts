import { useRef, useState } from 'react';

type State = { query: string; index: number; entries: readonly string[] };
export function searchPrompts(entries: readonly string[], query: string): string[] {
  const needle = query.toLocaleLowerCase();
  return [...new Set(entries)].filter(value => value.toLocaleLowerCase().includes(needle));
}
export function useHistorySearch(load: () => readonly string[]) {
  const live = useRef<State | null>(null);
  const [state, setState] = useState<State | null>(null);
  function publish(next: State | null) { live.current = next; setState(next); }
  function open() { publish({ query: '', index: 0, entries: load() }); }
  function query(value: string) { if (live.current) publish({ ...live.current, query: value, index: 0 }); }
  function move(delta: number) {
    const current = live.current;
    if (!current) return;
    const length = searchPrompts(current.entries, current.query).length;
    if (length) publish({ ...current, index: (current.index + delta + length) % length });
  }
  function accept() {
    const current = live.current;
    if (!current) return;
    const value = searchPrompts(current.entries, current.query)[current.index];
    if (value !== undefined) publish(null);
    return value;
  }
  return { state, current: () => live.current, open, query, move, accept, cancel: () => publish(null) };
}
