/** What an interceptor can pass to `next()`. */
export interface NextOptions {
  /**
   * Stops what this next() starts when it aborts: next() rejects at once with the signal's
   * reason, and the signal the rest of the chain sees (`ctx.signal`, `callSignal()` in the
   * handler and the services it calls) aborts, so it stops at its next checkpoint. Covers
   * this next() only: the interceptor's own code after it (a catch, a finally) isn't
   * refused, and a later next() (a retry) starts with a signal that isn't aborted.
   *
   *   intercept(ctx, next) { return next({ signal: AbortSignal.timeout(5_000) }); }
   */
  signal?: AbortSignal;
}

/** An interceptor's `next()`: runs the rest of the chain and resolves with its value. */
export type InterceptorNext = (options?: NextOptions) => Promise<unknown>;
