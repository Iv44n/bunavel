import type { InterceptorNext } from '@bunavel/core';
import type { Context } from '../context';

export interface Interceptor<C = Context> {
  /**
   * Onion-style: code before `next()` runs on the way in, after it on the way out. The first
   * interceptor registered is the outermost (global, then controller, then method).
   *
   * `next({ signal })` stops what it starts when `signal` aborts: it rejects at once with the
   * signal's reason, and `ctx.signal` aborts, so the handler stops at its next checkpoint.
   *
   *   intercept(ctx, next) { return next({ signal: AbortSignal.timeout(5_000) }); }
   *
   * After an abort, what runs inside that next() (inner interceptors, the handler) finishes
   * in the background: `finally` blocks run, values are dropped, errors other than the abort
   * are logged. On a stream (`@Sse()`, a streamed reply), interceptors see its start (the
   * handler returning the iterable), not each item.
   */
  intercept(ctx: C, next: InterceptorNext): unknown;
}
