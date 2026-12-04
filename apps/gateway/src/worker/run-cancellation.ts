/** Watch the durable Run, not a single HTTP request or queue delivery. */
export function watchRunCancellation(loadStatus: () => Promise<string | undefined>) {
  const controller = new AbortController();
  let pending = false;
  const check = async () => {
    if (pending || controller.signal.aborted) return;
    pending = true;
    try {
      if (await loadStatus() === 'cancelled') controller.abort(new Error('Run cancelled.'));
    } catch {
      // Retry transient database reads on the next tick.
    } finally {
      pending = false;
    }
  };
  const interval = setInterval(() => void check(), 300);
  interval.unref();
  return { controller, check, stop: () => clearInterval(interval) };
}

/** Return null on confirmed Run cancellation, without hiding other errors. */
export async function runUntilCancellation<T>(
  loadStatus: () => Promise<string | undefined>,
  operation: (signal: AbortSignal) => Promise<T>,
): Promise<T | null> {
  const { controller, check, stop } = watchRunCancellation(loadStatus);
  try {
    await check();
    if (controller.signal.aborted) return null;
    const result = await operation(controller.signal);
    return controller.signal.aborted ? null : result;
  } catch (error) {
    if (controller.signal.aborted) return null;
    throw error;
  } finally {
    stop();
  }
}
