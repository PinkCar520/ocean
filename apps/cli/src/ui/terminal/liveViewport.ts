import {createContext} from 'react';

// Composer edits can change Yoga geometry without rendering the message tree.
export const FrameListeners = createContext<Set<() => void> | null>(null);

export function routeMouseReport(input:string, scroll:(up:boolean)=>void) {
  // Ink removes the leading escape. Consume clicks and releases too so
  // terminal coordinates never reach the prompt or an approval shortcut.
  const match = /^\[<(\d+);\d+;\d+([Mm])$/.exec(input);
  if (!match) return false;
  const button = Number(match[1]) & ~28;
  if (match[2] === 'M' && (button === 64 || button === 65)) scroll(button === 64);
  return true;
}
