import { MAX_TIMER_MS } from '../locks.constants';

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
