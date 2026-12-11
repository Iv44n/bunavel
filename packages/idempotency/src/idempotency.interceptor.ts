import { holderOf } from '@bunavel/core/internal';
import { inject, Injectable, type InterceptorNext } from '@bunavel/core';
import type { Context, Interceptor, RouteInfo } from '@bunavel/http';
import { IdempotencyKeeper } from './idempotency-keeper';
import { IdempotencyLate } from './idempotency-late';
import { IDEMPOTENCY_OPTIONS, IDEMPOTENT, REPLAYED_HEADER } from './idempotency.constants';
import { IdempotencyException } from './idempotency.exception';
import type {
  Awaitable,
  IdempotentOptions,
  InFlightPolicy,
} from './interfaces/module-options.interface';
import type { StoredResponse } from './interfaces/store.interface';
import { IdempotencyStorage } from './stores/idempotency-storage';
import { defaultFingerprint, storageKey } from './utils/fingerprint';
import { parseKey } from './utils/parse-key';
import {
  type HeldClaim,
  type Outcome,
  type RequestState,
  requestStates,
} from './utils/request-state';
import { isAbort, uncacheable } from './utils/value-response';
import { waitForRecord } from './utils/wait-for-record';

/** How one route is covered, from the module's options and its `@Idempotent()`. */
interface Plan {
  /** `@Idempotent()` routes run whatever their method. */
  anyMethod: boolean;
  ttl: number;
  required: boolean;
  scope: (ctx: Context) => string | null | undefined;
  namespace: string;
  fingerprint: false | ((ctx: Context) => Awaitable<string>) | undefined;
  inFlight: InFlightPolicy;
}

const settle = (p: Promise<unknown>): Promise<Outcome> =>
  p.then(
    (value) => ({ ok: true, value }),
    (error: unknown) => ({ ok: false, error }),
  );

/**
 * Claims the request's Idempotency-Key, replays a finished request's response, and refuses
 * a reused key (422) or a duplicate still running (409). Runs after guards, so the key is
 * scoped to `ctx.user`. The response is stored by IdempotencyModule's middleware once the
 * route has answered (after filters, before compression), or the key released.
 *
 * Each `next()` an outer interceptor calls (a retry) claims again. A handler still running
 * after its response went out (an inner `next({ signal })` timed out, the client went away)
 * keeps the key until it really ends: its value is stored then, or the key released.
 *
 * `@Idempotent()` applies it to a route or controller; for every POST and PATCH (the
 * `methods` option), `app.useGlobalInterceptors(IdempotencyInterceptor)`.
 */
@Injectable()
export class IdempotencyInterceptor implements Interceptor {
  private readonly options = inject(IDEMPOTENCY_OPTIONS);
  private readonly store = inject(IdempotencyStorage).store;
  private readonly keeper = inject(IdempotencyKeeper);
  private readonly late = inject(IdempotencyLate);
  private readonly plans = new WeakMap<RouteInfo, Plan>();

  intercept(ctx: Context, next: InterceptorNext): unknown {
    const plan = this.planFor(ctx.route);

    if (!plan.anyMethod && !this.options.methods.has(ctx.req.method)) return next();

    const state = requestStates.get(ctx);

    if (state === undefined)
      throw new Error(
        `IdempotencyInterceptor on ${ctx.route.method} ${ctx.route.path}: IdempotencyModule's middleware did not run; import IdempotencyModule.forRoot() in the app`,
      );

    // A second interceptor (global and per route) inside the first's attempt.
    if (state.active) return next();

    const raw = ctx.req.headers.get(this.options.header);

    if (raw === null) {
      if (plan.required) throw new IdempotencyException('missing', this.options.docsUrl);

      return next();
    }

    const key = parseKey(raw);

    if (key === undefined) throw new IdempotencyException('invalid', this.options.docsUrl);

    state.active = true;

    return this.attempt(ctx, next, plan, state, key).finally(() => {
      state.active = false;
    });
  }

  private async attempt(
    ctx: Context,
    next: InterceptorNext,
    plan: Plan,
    state: RequestState,
    clientKey: string,
  ): Promise<unknown> {
    const scope = `${plan.namespace}${plan.scope(ctx) ?? ''}`;
    // The served route: its method, template (global prefix and URI version included) and
    // version (header and media-type versions share a template).
    const route = ctx.route;
    const key = storageKey(
      scope,
      `${route.method} ${route.path} ${route.version ?? ''}`,
      clientKey,
    );
    const fingerprint = await this.fingerprintOf(ctx, plan, scope, state);
    const who = { clientKey, scope };

    for (;;) {
      const result = await this.store.claim(key, fingerprint, this.options.lockTimeout);

      if (result.claimed) {
        const claim: HeldClaim = {
          key,
          token: result.token,
          clientKey,
          scope,
          ttl: plan.ttl,
          phase: 'running',
          release: undefined,
        };

        state.claim = claim;
        this.keeper.renew(ctx, claim);
        this.keeper.event('claimed', ctx, who);

        return this.run(ctx, next, state, claim);
      }

      let record = result.record;

      if (record.fingerprint !== fingerprint) {
        this.keeper.event('mismatch', ctx, who);
        throw new IdempotencyException('mismatch', this.options.docsUrl);
      }

      if (record.state === 'pending') {
        const waited =
          plan.inFlight === 'reject'
            ? undefined
            : await waitForRecord(this.store, key, plan.inFlight, ctx.signal);

        // Freed meanwhile (the first failed): claim it for this request.
        if (waited === null) continue;

        if (waited === undefined || waited.state === 'pending') {
          this.keeper.event('conflict', ctx, who);
          throw new IdempotencyException('in-flight', this.options.docsUrl);
        }

        record = waited;

        if (record.fingerprint !== fingerprint) {
          this.keeper.event('mismatch', ctx, who);
          throw new IdempotencyException('mismatch', this.options.docsUrl);
        }
      }

      if (record.state === 'done') {
        this.keeper.event('replayed', ctx, who, { status: record.response.status });

        return replay(record.response);
      }
    }
  }

  /** Runs the handler under the claim, and settles the claim from how it ended. */
  private async run(
    ctx: Context,
    next: InterceptorNext,
    state: RequestState,
    claim: HeldClaim,
  ): Promise<unknown> {
    state.handler = undefined;
    const outcome = await settle(Promise.resolve().then(() => next()));

    if (!outcome.ok && isAbort(outcome.error, ctx)) {
      // next() gave up (a timeout, a disconnect), but the handler may still be running: the
      // key follows its own end (see IdempotencyLate).
      claim.phase = 'late';
      state.claim = undefined;
      const handler = state.handler as RequestState['handler'];
      const work = handler
        ? settle(handler.promise)
        : Promise.resolve(holderOf(ctx).settled()).then(() => undefined);

      void this.late.afterEnd(ctx, claim, work);
      throw outcome.error;
    }

    if (claim.phase === 'late') {
      // The response went out already (an outer timeout answered): the handler has ended now.
      state.claim = undefined;
      await this.late.finish(ctx, claim, outcome);

      if (!outcome.ok) throw outcome.error;

      return outcome.value;
    }

    if (!outcome.ok) {
      if (this.keeper.storable(outcome.error)) claim.phase = 'respond';
      else await this.releaseNow(ctx, state, claim, 'failed');

      throw outcome.error;
    }

    if (uncacheable(outcome.value)) await this.releaseNow(ctx, state, claim, 'stream');
    else claim.phase = 'respond';

    return outcome.value;
  }

  /**
   * Frees the key before the outcome goes on, so a retry (an outer interceptor's next
   * attempt, or the client's) can claim it at once.
   */
  private async releaseNow(
    ctx: Context,
    state: RequestState,
    claim: HeldClaim,
    reason: string,
  ): Promise<void> {
    state.claim = undefined;
    await this.keeper.release(ctx, claim, 0, reason, undefined);
  }

  private async fingerprintOf(
    ctx: Context,
    plan: Plan,
    scope: string,
    state: RequestState,
  ): Promise<string> {
    if (plan.fingerprint === false) return '-';

    if (plan.fingerprint === undefined) {
      // Once per request: a retry attempt reuses it (the body isn't read twice).
      const limit = Math.min(this.options.maxRequestBodySize, ctx.route.maxBodySize ?? Infinity);
      const fp = (state.fingerprint ??= await defaultFingerprint(ctx, scope, limit));

      if (fp.oversized) throw new IdempotencyException('too-large', this.options.docsUrl);

      return fp.value;
    }

    const custom = await plan.fingerprint(ctx);

    // Any length in, a fixed length out (the stores keep up to 255 characters).
    return new Bun.CryptoHasher('sha256').update(String(custom)).digest('base64url');
  }

  private planFor(route: RouteInfo): Plan {
    let plan = this.plans.get(route);

    if (plan) return plan;

    const o = this.options;
    const meta = route.metadata.get(IDEMPOTENT) as IdempotentOptions | undefined;
    const scope = meta?.scope;

    plan = {
      anyMethod: meta !== undefined,
      ttl: meta?.ttl ?? o.ttl,
      required: meta?.required ?? o.required,
      scope: typeof scope === 'function' ? scope : o.scope,
      namespace: typeof scope === 'string' ? `${scope}\u0001` : '',
      fingerprint: meta?.fingerprint !== undefined ? meta.fingerprint : o.fingerprint,
      inFlight: meta?.inFlight ?? o.inFlight,
    };
    this.plans.set(route, plan);

    return plan;
  }
}

/** The stored response, again, marked as a replay. */
function replay(stored: StoredResponse): Response {
  const headers = new Headers(stored.headers);

  headers.set(REPLAYED_HEADER, 'true');
  const empty = stored.status === 204 || stored.status === 205 || stored.status === 304;
  const body = stored.body.byteLength === 0 && empty ? null : stored.body;

  return new Response(body, { status: stored.status, statusText: stored.statusText, headers });
}
