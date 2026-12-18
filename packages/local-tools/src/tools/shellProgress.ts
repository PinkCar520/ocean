import type { ChildProcess } from 'node:child_process';

export interface ShellProgress {
  stdout: string;
  stderr: string;
  bytes: number;
  elapsedMs: number;
  truncated: boolean;
}
export type ShellProgressListener = (progress: ShellProgress) => void;
const TAIL = 8192;
const INTERVAL = 100;

/** Observe the existing child, without replacing exec's timeout, maxBuffer,
 * cancellation, decoding, or sandbox execution contract. UI only. */
export function observeShellProgress<P extends Promise<unknown> & { child: ChildProcess }>(
  pending: P, listener?: ShellProgressListener,
): P {
  if (!listener) return pending;
  const start = Date.now();
  let stdout = '', stderr = '', bytes = 0, truncated = false, last = -Infinity, closed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const publish = () => {
    timer = undefined;
    if (closed) return;
    last = Date.now();
    try { listener({ stdout, stderr, bytes, elapsedMs: Math.max(0, last - start), truncated }); }
    catch { /* presentation must not change the execution outcome */ }
  };
  const receive = (channel: 'stdout' | 'stderr', chunk: string | Buffer) => {
    if (closed) return;
    const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
    bytes += typeof chunk === 'string' ? Buffer.byteLength(chunk) : chunk.length;
    const combined = (channel === 'stdout' ? stdout : stderr) + text;
    truncated ||= combined.length > TAIL;
    if (channel === 'stdout') stdout = combined.slice(-TAIL);
    else stderr = combined.slice(-TAIL);
    if (timer === undefined) {
      const delay = INTERVAL - (Date.now() - last);
      if (delay <= 0) publish();
      else { timer = setTimeout(publish, delay); timer.unref(); }
    }
  };
  const out = (chunk: string | Buffer) => receive('stdout', chunk);
  const err = (chunk: string | Buffer) => receive('stderr', chunk);
  pending.child.stdout?.on('data', out);
  pending.child.stderr?.on('data', err);
  const close = () => {
    closed = true;
    if (timer !== undefined) clearTimeout(timer);
    pending.child.stdout?.off('data', out);
    pending.child.stderr?.off('data', err);
  };
  void pending.then(close, close);
  return pending;
}
