/**
 * Lightweight browser Performance API instrumentation helper for critical auction actions.
 * Creates performance.mark / performance.measure entries visible in DevTools Performance tab
 * without altering control flow or exposing sensitive payloads.
 */
export async function measureAuctionAction<T>(
  actionName: string,
  fn: () => Promise<T>
): Promise<T> {
  const canMeasure =
    typeof performance !== 'undefined' &&
    typeof performance.mark === 'function' &&
    typeof performance.measure === 'function';

  if (!canMeasure) {
    return fn();
  }

  const id = `${actionName}-${Math.round(performance.now())}`;
  const startMark = `osl:${id}:start`;
  const endMark = `osl:${id}:end`;
  const measureName = `osl:${actionName}`;

  performance.mark(startMark);
  try {
    return await fn();
  } finally {
    try {
      performance.mark(endMark);
      const entry = performance.measure(measureName, startMark, endMark);
      if (import.meta.env?.DEV || (typeof window !== 'undefined' && (window as any).__OSL_PERF_DEBUG__)) {
        console.debug(`[OSL Perf] ${actionName}: ${entry.duration.toFixed(1)} ms`);
      }
      performance.clearMarks(startMark);
      performance.clearMarks(endMark);
    } catch {
      // Ignore Performance API cleanup errors
    }
  }
}
