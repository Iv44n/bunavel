import { longTimeout } from './long-timeout';

/** Wait for `promise` up to `ms` (ref'd: used during shutdown). True if it settled. */
export async function settleWithin(promise: Promise<unknown>, ms: number): Promise<boolean> {
  let cancel: (() => void) | undefined;
  const timedOut = new Promise<false>((resolve) => {
    cancel = longTimeout(() => resolve(false), ms, true);
  });
  const settled = promise.then(
    () => true,
    () => true,
  );
  const result = await Promise.race([settled, timedOut]);

  cancel?.();

  return result;
}
