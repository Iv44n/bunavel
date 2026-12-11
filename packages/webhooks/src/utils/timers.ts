import { MAX_TIMER_MS } from '../webhooks.constants';

/** A setTimeout that accepts delays past 2^31-1 ms. Returns a cancel function. */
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

/**
 * An idle wait: until `ms` pass, `wake()` is called, or the signal aborts. A wake while busy
 * is remembered, so the next wait returns at once instead of missing it.
 */
export class Wakeup {
  private pending = false;
  private resolveWait: (() => void) | undefined;

  wake(): void {
    if (this.resolveWait) this.resolveWait();
    else this.pending = true;
  }

  wait(ms: number, signal: AbortSignal): Promise<void> {
    if (this.pending || signal.aborted) {
      this.pending = false;

      return Promise.resolve();
    }

    return new Promise<void>((resolve) => {
      const done = () => {
        cancel();
        signal.removeEventListener('abort', done);
        this.resolveWait = undefined;
        this.pending = false;
        resolve();
      };

      const cancel = longTimeout(done, ms);

      signal.addEventListener('abort', done, { once: true });
      this.resolveWait = done;
    });
  }
}

/** Milliseconds from a `Retry-After` header (seconds or an HTTP date); undefined if absent or bad. */
export function parseRetryAfter(value: string | null, now: number): number | undefined {
  if (value === null) return undefined;

  const trimmed = value.trim();

  if (/^\d+(\.\d+)?$/.test(trimmed)) return Math.round(Number(trimmed) * 1000);

  const at = Date.parse(trimmed);

  return Number.isNaN(at) ? undefined : Math.max(0, at - now);
}
