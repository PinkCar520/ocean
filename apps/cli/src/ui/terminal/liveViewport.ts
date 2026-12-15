import {createContext, useEffect, useRef} from 'react';
import {useStdin} from 'ink';

// Composer edits can change Yoga geometry without rendering the message tree.
export const FrameListeners = createContext<Set<() => void> | null>(null);

export function routeMouseReport(input:string, scroll:(up:boolean)=>void) {
  // Ink removes the leading escape. Consume clicks and releases too so
  // terminal coordinates never reach the prompt or an approval shortcut.
  const match = /^(?:\x1b)?\[<(\d+);\d+;\d+([Mm])$/.exec(input);
  if (!match) return false;
  const button = Number(match[1]) & ~28;
  if (match[2] === 'M' && (button === 64 || button === 65)) scroll(button === 64);
  return true;
}

/** Ink 8 deliberately drops SGR mouse reports before useInput. Observe raw
 * stdin instead, without consuming or re-emitting ordinary keyboard input.
 * The key router only discards mouse reports from older Ink; it never scrolls
 * a second time. Restrict the raw observer to mouse-only batches and bound
 * partial sequences so pasted text is not interpreted as a command. */
export function useMouseReports(active: boolean, scroll: (up:boolean)=>void) {
  const {stdin} = useStdin();
  const handler = useRef(scroll);
  handler.current = scroll;
  useEffect(() => {
    if (!active) return;
    let pending = '';
    const onData = (chunk: Buffer | string) => {
      let input = pending + chunk.toString();
      pending = '';
      if (!input.startsWith('\x1b[<') && !input.startsWith('\x1b')) return;
      const reports: string[] = [];
      for (;;) {
        const match = /^\x1b\[<\d{1,3};\d{1,6};\d{1,6}[Mm]/.exec(input);
        if (!match) break;
        reports.push(match[0]);
        input = input.slice(match[0].length);
      }
      if (input && input.length <= 32 && /^(?:\x1b(?:\[(?:<(?:\d{0,3}(?:;\d{0,6}(?:;\d{0,6})?)?)?)?)?)$/.test(input)) pending = input;
      else if (input) return;
      for (const report of reports) routeMouseReport(report, up => handler.current(up));
    };
    stdin.on('data', onData);
    return () => { stdin.removeListener('data', onData); };
  }, [active, stdin]);
}
