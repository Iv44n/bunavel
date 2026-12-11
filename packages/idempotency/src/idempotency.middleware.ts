import { inject, Injectable } from '@bunavel/core';
import type { Context, Middleware, Next } from '@bunavel/http';
import { IdempotencyKeeper } from './idempotency-keeper';
import { IdempotencyLate } from './idempotency-late';
import { IDEMPOTENCY_OPTIONS, IDEMPOTENT } from './idempotency.constants';
import { newState, type RequestState, requestStates } from './utils/request-state';

/**
 * The half of idempotency that sees the final response: IdempotencyModule applies it to
 * every route. Middleware runs around guards, interceptors, the handler and the exception
 * filters, so the response it stores is the one the client gets (an error answer included),
 * and inside the app's `app.use()` middleware, so it stores the body before compression
 * and a replay is compressed again for the client asking.
 *
 * Requests the interceptor can't cover (methods outside `methods`, routes without
 * `@Idempotent()`) pass through without an allocation.
 */
@Injectable()
export class IdempotencyMiddleware implements Middleware {
  private readonly options = inject(IDEMPOTENCY_OPTIONS);
  private readonly keeper = inject(IdempotencyKeeper);
  private readonly late = inject(IdempotencyLate);

  use(ctx: Context, next: Next): Response | Promise<Response> {
    if (!this.options.methods.has(ctx.req.method) && !ctx.route.metadata.has(IDEMPOTENT))
      return next();

    const state = newState();

    requestStates.set(ctx, state);
    const res = next();

    return res instanceof Promise
      ? res.then((r) => this.finish(ctx, state, r))
      : this.finish(ctx, state, res);
  }

  private finish(ctx: Context, state: RequestState, res: Response): Response | Promise<Response> {
    const claim = state.claim;

    if (claim === undefined) return res;

    // The response went out before the handler ended (an outer timeout, a disconnect): the
    // interceptor stores or releases once it really ends.
    if (claim.phase !== 'respond') {
      claim.phase = 'late';
      this.late.arm(ctx, claim);

      return res;
    }

    // A taken-over request (a WebSocket upgrade) has no response.
    if (!(res instanceof Response)) return this.keeper.release(ctx, claim, 0, 'no response', res);

    return this.keeper.keep(ctx, claim, res);
  }
}
