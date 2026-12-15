import { useEffect, useState } from 'react';
import { useStdout } from 'ink';

// Terminal dimensions may be absent on injected or non-TTY streams.
// Keep the actual stream (including the injected PTY in tests) and existing
// fallback dimensions. No process-global stdout substitution.
type TerminalStdout = NodeJS.WritableStream & Partial<Pick<NodeJS.WriteStream,'rows'|'columns'|'isTTY'>>;
export function useTerminalStdout(){
  const context=useStdout();
  return {...context,stdout:context.stdout as TerminalStdout};
}

// Ink 6.8 does not export useWindowSize. Observe the actual Ink output stream.
export function useTerminalWindowSize() {
  const { stdout } = useTerminalStdout();
  const readSize = () => ({ columns: stdout.columns || 80, rows: stdout.rows || 24 });
  const [size, setSize] = useState(readSize);
  useEffect(() => {
    const update = () => {
      const next = readSize();
      setSize(previous => previous.columns === next.columns && previous.rows === next.rows ? previous : next);
    };
    stdout.on('resize', update);
    update();
    return () => { stdout.removeListener('resize', update); };
  }, [stdout]);
  return size;
}
