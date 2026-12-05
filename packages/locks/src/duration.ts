/** Milliseconds, or a string such as `'500ms'`, `'30s'`, `'5m'`, `'1h'`, `'1d'`. */
export type Duration = number | `${number}${'ms' | 's' | 'm' | 'h' | 'd'}`;

const UNITS: Record<string, number> = { ms: 1, s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 };

/**
 * A Duration in ms. `allowZero` accepts 0 (for `wait`); everything else must be a finite
 * number > 0. Throws a RangeError naming `what` otherwise.
 */
export function toMs(value: Duration, what: string, allowZero = false): number {
  let ms: number = Number.NaN;
  if (typeof value === 'number') ms = value;
  else if (typeof value === 'string') {
    const match = /^(\d+(?:\.\d+)?)(ms|s|m|h|d)$/.exec(value.trim());
    if (match) ms = Number(match[1]) * UNITS[match[2]!]!;
  }
  if (!Number.isFinite(ms) || ms < 0 || (!allowZero && ms === 0)) {
    throw new RangeError(
      `${what} must be ${allowZero ? '>= 0' : '> 0'}: a number of ms or a string like '30s', got ${String(value)}`,
    );
  }
  return ms;
}

/** setTimeout's limit; longer delays fire at once, so they are chained. */
export const MAX_TIMER_MS = 2 ** 31 - 1;

/**
 * A setTimeout that accepts delays past 2^31-1 ms. Unref'd (it doesn't keep the process
 * alive) unless `ref` is set: shutdown waits must hold the process until they finish.
 */
export function longTimeout(fn: () => void, ms: number, ref = false): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let cancelled = false;
  const arm = (left: number) => {
    timer = setTimeout(
      () => {
        if (cancelled) return;
        if (left > MAX_TIMER_MS) arm(left - MAX_TIMER_MS);
        else fn();
      },
      Math.max(0, Math.min(left, MAX_TIMER_MS)),
    );
    if (!ref) timer.unref();
  };
  arm(ms);
  return () => {
    cancelled = true;
    clearTimeout(timer);
  };
}

/** Resolves after `ms`; rejects with the signal's reason if it aborts first. */
export function sleep(ms: number, signal?: AbortSignal, ref = false): Promise<void> {
  if (signal?.aborted) return Promise.reject(signal.reason);
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      cancel();
      reject(signal!.reason);
    };
    const cancel = longTimeout(
      () => {
        signal?.removeEventListener('abort', onAbort);
        resolve();
      },
      ms,
      ref,
    );
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}
