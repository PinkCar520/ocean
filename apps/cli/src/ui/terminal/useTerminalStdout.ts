import { useStdout } from 'ink';

// Ink 8 accepts arbitrary writable streams; terminal dimensions are optional.
// Keep the actual stream (including the injected PTY in tests) and existing
// fallback dimensions. No process-global stdout substitution.
type TerminalStdout = NodeJS.WritableStream & Partial<Pick<NodeJS.WriteStream,'rows'|'columns'|'isTTY'>>;
export function useTerminalStdout(){
  const context=useStdout();
  return {...context,stdout:context.stdout as TerminalStdout};
}
