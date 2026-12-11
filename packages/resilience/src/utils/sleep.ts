import type { CallScope } from '@bunavel/core/internal';

/**
 * Waits `ms`, or rejects with the reason of `signal` or of `call` (the call it runs in) when
 * either aborts first. The call's signal is only built when there is a wait to end.
 */
export function sleep(
  ms: number,
  signal: AbortSignal | undefined,
  call?: CallScope,
): Promise<void> {
  if (signal?.aborted) return Promise.reject(signal.reason);

  if (call?.aborted) return Promise.reject(call.signal.reason);

  const callSignal = call?.signal;

  return new Promise((resolve, reject) => {
    const onAbort = (event: Event) => {
      clearTimeout(timer);
      done();
      reject((event.target as AbortSignal).reason);
    };

    const done = () => {
      signal?.removeEventListener('abort', onAbort);
      callSignal?.removeEventListener('abort', onAbort);
    };

    const timer = setTimeout(() => {
      done();
      resolve();
    }, ms);

    signal?.addEventListener('abort', onAbort, { once: true });
    callSignal?.addEventListener('abort', onAbort, { once: true });
  });
}
