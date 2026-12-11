import { MAX_TIMER_MS } from '../workflows.constants';

/** A setTimeout that accepts delays past 2^31-1 ms. Returns its cancel function. */
export function longTimeout(fn: () => void, ms: number, unref = false): () => void {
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

    if (unref) timer.unref();
  };

  arm(ms);

  return () => {
    cancelled = true;
    clearTimeout(timer);
  };
}

/** Wait for `promise` up to `ms`. True if it settled. */
export async function settleWithin(promise: Promise<unknown>, ms: number): Promise<boolean> {
  let cancel: (() => void) | undefined;
  const timedOut = new Promise<false>((resolve) => {
    cancel = longTimeout(() => resolve(false), ms);
  });
  const settled = promise.then(
    () => true,
    () => true,
  );
  const result = await Promise.race([settled, timedOut]);

  cancel?.();

  return result;
}

/** A promise that never settles: how a durable operation that can't finish now halts the run. */
export function never<T>(): Promise<T> {
  return new Promise<T>(() => {});
}
