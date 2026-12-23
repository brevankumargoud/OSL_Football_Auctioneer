import { AsyncLocalStorage } from 'node:async_hooks';

export interface RequestTimings {
  startTime: number;
  authMs: number;
  dbMs: number;
  authCacheHit?: boolean;
}

const timingStorage = new AsyncLocalStorage<RequestTimings>();

export function runWithRequestTiming<T>(fn: () => Promise<T>): {
  promise: Promise<T>;
  timings: RequestTimings;
} {
  const timings: RequestTimings = {
    startTime: performance.now(),
    authMs: 0,
    dbMs: 0,
  };
  const promise = timingStorage.run(timings, fn);
  return { promise, timings };
}

export function getRequestTimings(): RequestTimings | undefined {
  return timingStorage.getStore();
}

export function recordAuthTiming(durationMs: number, cacheHit: boolean = false): void {
  const store = timingStorage.getStore();
  if (store) {
    store.authMs += durationMs;
    if (cacheHit) store.authCacheHit = true;
  }
}

export function recordDbTiming(durationMs: number): void {
  const store = timingStorage.getStore();
  if (store) {
    store.dbMs += durationMs;
  }
}

export function buildServerTimingHeader(timings: RequestTimings): string {
  const totalMs = Math.max(0, performance.now() - timings.startTime);
  const parts = [
    `total;dur=${totalMs.toFixed(1)}`,
    `auth;dur=${timings.authMs.toFixed(1)}${timings.authCacheHit ? ';desc="cache-hit"' : ''}`,
    `db;dur=${timings.dbMs.toFixed(1)}`,
  ];
  return parts.join(', ');
}
