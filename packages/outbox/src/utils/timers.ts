import { MAX_TIMER_MS } from '../outbox.constants';

/**
 * A setTimeout that accepts delays past 2^31-1 ms. Ref'd on purpose: a relay-only process
 * (a worker that never calls listen()) is kept alive by its poll and election waits, and
 * stop() cancels them so the process can exit after `app.close()`.
 */
export function longTimeout(fn: () => void, ms: number): () => void {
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

/** Resolves after `ms`, or as soon as `signal` aborts (never rejects). */
export function pause(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.resolve();

  return new Promise((resolve) => {
    const done = () => {
      cancel();
      signal?.removeEventListener('abort', done);
      resolve();
    };

    const cancel = longTimeout(done, ms);

    signal?.addEventListener('abort', done, { once: true });
  });
}
