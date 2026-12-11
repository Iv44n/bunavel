import { MAX_TIMER_MS } from '../queue.constants';

/** Resolves true if `promise` settles within `ms`, else false. Never rejects; clears its timer. */
export async function within(promise: Promise<unknown>, ms: number): Promise<boolean> {
  const settled = promise.then(
    () => true,
    () => true,
  );

  if (!(ms > 0 && ms <= MAX_TIMER_MS)) return ms > MAX_TIMER_MS ? settled : false;

  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), ms);
  });

  try {
    return await Promise.race([settled, timeout]);
  } finally {
    clearTimeout(timer);
  }
}
