import type { AttemptContext } from './interfaces/attempt-context.interface';

let active: AttemptContext | undefined;

/**
 * The current attempt of the resilient method (or `execute()` callback) that is running. Call
 * it synchronously at the top of the method, before any `await`, like `inject()` in a
 * constructor: bunavel doesn't use AsyncLocalStorage, so there is no attempt after an await.
 *
 *   @Retry() @Timeout('2s')
 *   async rates(currency: string) {
 *     const { signal, attempt } = currentAttempt();
 *     return (await fetch(`${this.base}/${currency}`, { signal })).json();
 *   }
 */
export function currentAttempt(): AttemptContext {
  if (!active) {
    throw new Error(
      'currentAttempt() was called outside a resilient call. Call it synchronously at the start ' +
        'of a method with a resilience decorator (or of an execute() callback), before any await.',
    );
  }

  return active;
}

/** @internal Runs `fn` with `ctx` as the current attempt (synchronously). */
export function invoke<T>(fn: (ctx: AttemptContext) => T | PromiseLike<T>, ctx: AttemptContext) {
  const prev = active;

  active = ctx;

  try {
    return fn(ctx);
  } finally {
    active = prev;
  }
}
