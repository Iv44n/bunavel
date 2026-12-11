const MAX_TIMER_MS = 2 ** 31 - 1;

export function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  // 0 disables; so does anything setTimeout can't hold (it would clamp >2^31-1 to 1ms and fire at once).
  if (!(ms > 0 && ms <= MAX_TIMER_MS)) return promise;

  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out after ${ms}ms`)), ms);
  });

  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}
