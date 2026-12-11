import type { IdempotencyRecord, IdempotencyStore } from '../interfaces/store.interface';

/**
 * Polls a key held by a request in flight until it finishes or is freed, for at most
 * `policy.wait` ms: the finished record, `null` when the key was freed (the first request
 * failed, so this one may claim it), or `undefined` when time ran out. Polls start every
 * `interval` ms (default 25) and back off to 8× that. Stops early when `signal` aborts
 * (the client went away), throwing its reason.
 */
export async function waitForRecord(
  store: IdempotencyStore,
  key: string,
  policy: { wait: number; interval?: number },
  signal: AbortSignal,
): Promise<IdempotencyRecord | null | undefined> {
  const deadline = Date.now() + policy.wait;
  const base = policy.interval ?? 25;
  let delay = base;

  for (;;) {
    const left = deadline - Date.now();

    if (left <= 0) return undefined;

    await sleep(Math.min(delay, left), signal);
    delay = Math.min(delay * 2, base * 8);
    const record = await store.get(key);

    if (record === undefined) return null;

    if (record.state === 'done') return record;
  }
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();

  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };

    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);

    signal.addEventListener('abort', onAbort, { once: true });
  });
}
