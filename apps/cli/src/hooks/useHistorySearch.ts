import { useRef, useState } from 'react';

type State = { query: string; offset: number; index: number; entries: readonly string[] };
export function searchPrompts(entries: readonly string[], query: string): string[] {
  const needle = query.trim().toLocaleLowerCase();
  const exact: string[] = [], fuzzy: string[] = [];
  for (const value of new Set(entries)) {
    const text = value.toLocaleLowerCase();
    if (text.includes(needle)) { exact.push(value); continue; }
    let offset = 0;
    for (const char of needle) {
      const found = text.indexOf(char, offset);
      if (found < 0) { offset = -1; break; }
      offset = found + char.length;
    }
    if (offset >= 0) fuzzy.push(value);
  }
  return [...exact, ...fuzzy];
}
export function useHistorySearch(load: () => readonly string[]) {
  const live = useRef<State | null>(null);
  const [state, setState] = useState<State | null>(null);
  function publish(next: State | null) { live.current = next; setState(next); }
  function open() { publish({ query: '', offset: 0, index: 0, entries: load() }); }
  function query(value: string, offset = value.length) { if (live.current) publish({ ...live.current, query: value, offset, index: value === live.current.query ? live.current.index : 0 }); }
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
