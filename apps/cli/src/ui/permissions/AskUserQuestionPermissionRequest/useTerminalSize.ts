import { useEffect, useState } from 'react'
import { useStdout } from 'ink'

/** Ink 6/8 expose a writable stream, which need not be a terminal. */
export function useTerminalSize() {
  const { stdout } = useStdout()
  const stream = stdout as typeof stdout & { columns?: number; rows?: number }
  const measure = () => ({
    columns: Math.max(1, stream.columns || 80),
    rows: Math.max(1, stream.rows || 24),
  })
  const [size, setSize] = useState(measure)
  useEffect(() => {
    const onResize = () => setSize(measure())
    onResize()
    stdout.on('resize', onResize)
    return () => { stdout.removeListener('resize', onResize) }
  }, [stdout])
  return size
}
