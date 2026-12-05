import { useRef, useState } from 'react';

/** Newest-first snapshot, synchronous position and draft; one read per navigation. */
export function useArrowKeyHistory(load: () => readonly string[]) {
  const index = useRef(0);
  const cache = useRef<readonly string[]>([]);
  const draft = useRef({ value: '', offset: 0 });
  const [active, setActive] = useState(false);
  function reset() {
    index.current = 0; cache.current = []; setActive(false);
  }
  function up(value: string, offset: number) {
    if (index.current === 0) {
      cache.current = load();
      draft.current = { value, offset };
    }
    if (index.current >= cache.current.length) return;
    const next = cache.current[index.current++];
    setActive(true);
    return { value: next, offset: 0 };
  }
  function down() {
    if (index.current === 0) return;
    index.current--;
    if (index.current === 0) {
      setActive(false); return draft.current;
    }
    const value = cache.current[index.current - 1];
    return { value, offset: value.length };
  }
  return { active, isActive: () => index.current > 0, up, down, reset };
}
