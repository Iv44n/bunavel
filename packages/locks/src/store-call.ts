import { LockStoreTimeoutError } from './errors';
import { longTimeout } from './utils/long-timeout';

/**
 * Run a store call bounded by `ms` (the Locks service's `storeTimeout`) and `signal`. `ref`
 * (the service is stopping) makes the timer hold the process open.
 */
export function callStore<T>(
  ms: number,
  ref: boolean,
  method: 'acquire' | 'renew' | 'release' | 'init',
  key: string,
  run: () => Promise<T>,
  signal?: AbortSignal,
  onLate?: (value: T) => void,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;

    const onAbort = () => {
      if (settled) return;

      finish();
      reject(signal!.reason);
    };

    // During shutdown the timer holds the process open, so close() can finish its releases.
    const cancel = longTimeout(
      () => {
        if (settled) return;

        finish();
        reject(new LockStoreTimeoutError(key, method, ms));
      },
      ms,
      ref,
    );

    const finish = () => {
      settled = true;
      cancel();
      signal?.removeEventListener('abort', onAbort);
    };

    if (signal?.aborted) return onAbort();

    signal?.addEventListener('abort', onAbort, { once: true });
    let promise: Promise<T>;

    try {
      promise = Promise.resolve(run());
    } catch (error) {
      promise = Promise.reject(error);
    }

    promise.then(
      (value) => {
        if (settled) return onLate?.(value);

        finish();
        resolve(value);
      },
      (error: unknown) => {
        if (settled) return;

        finish();
        reject(error);
      },
    );
  });
}
