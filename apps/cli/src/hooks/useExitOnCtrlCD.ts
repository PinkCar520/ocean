import { useCallback, useEffect, useRef, useState } from 'react';

export type ExitKey = 'Ctrl-C' | 'Ctrl-D';

// Preserve Ocean's existing two-second confirmation window. Input routing
// stays with the active host so embedded editors can retain their own keys.
export const EXIT_CONFIRM_MS = 2000;

export function useExitOnCtrlCD(onExit: () => void) {
  const [pending, setPending] = useState<ExitKey | null>(null);
  const armed = useRef<{ key: ExitKey; at: number } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const clear = useCallback(() => {
    armed.current = null;
    if (timer.current) clearTimeout(timer.current);
    timer.current = undefined;
  }, []);
  useEffect(() => clear, [clear]);
  const reset = useCallback(() => { clear(); setPending(null); }, [clear]);
  const press = useCallback((key: ExitKey) => {
    const now = Date.now();
    if (armed.current?.key === key && now - armed.current.at <= EXIT_CONFIRM_MS) {
      reset();
      onExit();
      return;
    }
    clear();
    armed.current = { key, at: now };
    setPending(key);
    timer.current = setTimeout(reset, EXIT_CONFIRM_MS);
  }, [clear, reset, onExit]);
  return { pending, press, reset };
}
