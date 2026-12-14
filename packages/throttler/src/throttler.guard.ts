import { Injectable, inject } from '@bunavel/core';
import { Context, type CanActivate, type RouteInfo } from '@bunavel/http';
import type { ThrottleOverride } from './interfaces/throttle-override.interface';
import type { ThrottlerRecord } from './interfaces/throttler-record.interface';
import { ThrottlerStorage } from './storage/throttler.storage';
import { skipAllKey, skipKey, throttleKey, THROTTLER_OPTIONS } from './throttler.constants';
import { ThrottlerException } from './throttler.exception';
import type { Awaitable, Limit } from './throttler.types';
import { clientIp } from './utils/client-ip.util';
import { isThenable } from './utils/is-thenable.util';
import { secondsUntil } from './utils/seconds-until.util';

/** One throttler as it applies to a route (decorators resolved). */
type Plan = {
  name: string;
  limit: Limit;
  ttl: number;
  skipIf: ((ctx: Context) => boolean) | undefined;
};

/** What one throttler said about this request, for the headers. */
type Outcome = { limit: number; ttl: number; record: ThrottlerRecord };

/** RateLimit-Policy: every limit applied, as `limit;w=seconds`. */
function policy(outcomes: Outcome[]): string {
  let out = '';

  for (const o of outcomes) out += `${out === '' ? '' : ', '}${o.limit};w=${secondsUntil(o.ttl)}`;

  return out;
}

/**
 * A limit function's result. Anything but an integer >= 0 throws (a 500): undefined or NaN
 * would otherwise compare false against the hit count and let every request through.
 * 0 is allowed and blocks every request.
 */
function computedLimit(plan: Plan, ctx: Context): number {
  const value: unknown = (plan.limit as (ctx: Context) => unknown)(ctx);

  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new Error(
      `Throttler '${plan.name}': the limit function for ${ctx.route.method} ${ctx.route.path} ` +
        `returned ${String(value)}; expected an integer >= 0`,
    );
  }

  return value;
}

/**
 * Whether `skipIf` skips this request. It must be synchronous: a promise (from an async
 * function) is truthy and would switch throttling off, so it fails the request instead, as an
 * invalid limit does.
 */
function skips(skipIf: ((ctx: Context) => unknown) | undefined, ctx: Context, where: string) {
  if (skipIf === undefined) return false;

  const value = skipIf(ctx);

  if (isThenable(value)) {
    // A native promise we refuse may still reject later: keep that from being unhandled. Not
    // other thenables, whose then() may start work.
    if (value instanceof Promise) value.catch(() => {});

    throw new Error(
      `Throttler ${where}: skipIf must be synchronous: return a boolean, not a promise`,
    );
  }

  return !!value;
}

/**
 * Enforces the configured limits. Apply app-wide with
 * `app.useGlobalGuards(ThrottlerGuard)` or per controller with `@UseGuards(ThrottlerGuard)`.
 * Stays synchronous with the memory store and a synchronous tracker. On a gateway message
 * (a WsContext) it counts per event, against the connection's IP (or the upgrade request's
 * forwarded header with `trustProxy`), and sets no headers. On a GraphQL resolver it counts
 * per field call against the operation's HTTP request (the upgrade request's over graphql-ws),
 * and on a microservice message (no client address) against one shared bucket; neither gets
 * headers.
 *
 * Extend it to change who requests count against:
 *
 *   class UserThrottlerGuard extends ThrottlerGuard {
 *     protected override getTracker(ctx: Context) {
 *       return ctx.user ? `user:${ctx.user.id}` : super.getTracker(ctx);
 *     }
 *   }
 */
@Injectable()
export class ThrottlerGuard implements CanActivate {
  protected readonly options = inject(THROTTLER_OPTIONS);
  protected readonly storage = inject(ThrottlerStorage);
  private readonly plans = new WeakMap<RouteInfo, Plan[]>();

  canActivate(ctx: Context): boolean | Promise<boolean> {
    if (skips(this.options.skipIf, ctx, 'options')) return true;

    const plans = this.plansFor(ctx.route);

    if (plans.length === 0) return true;

    const tracker = this.getTracker(ctx);

    return isThenable(tracker)
      ? Promise.resolve(tracker).then((t) => this.check(ctx, plans, t, 0, []))
      : this.check(ctx, plans, tracker, 0, []);
  }

  /** Who the request counts against. Default: `getTracker` from the options, else the client IP. */
  protected getTracker(ctx: Context): Awaitable<string> {
    const custom = this.options.getTracker?.(ctx);

    if (isThenable(custom)) {
      return Promise.resolve(custom).then((id) => id ?? this.ipTracker(ctx));
    }

    return custom ?? this.ipTracker(ctx);
  }

  /** The storage key for one throttler, route and tracker. */
  protected generateKey(ctx: Context, tracker: string, throttlerName: string): string {
    // A gateway message's path is its event: the gateway's path keeps two gateways apart.
    const gateway = (ctx as { namespace?: { path?: string } }).namespace?.path;
    const path = gateway === undefined ? ctx.route.path : `${gateway}#${ctx.route.path}`;

    return `${throttlerName}:${ctx.route.method}:${path}:${tracker}`;
  }

  private ipTracker(ctx: Context): string {
    // No address (a Unix socket, app.handle()): one shared bucket, rather than no limit.
    // The options carry trustProxy and ipv6Subnet: no per-request options object.
    return clientIp(ctx, this.options) ?? 'unknown';
  }

  private check(
    ctx: Context,
    plans: Plan[],
    tracker: string,
    start: number,
    outcomes: Outcome[],
  ): boolean | Promise<boolean> {
    for (let i = start; i < plans.length; i++) {
      const plan = plans[i]!;

      if (skips(plan.skipIf, ctx, `'${plan.name}'`)) continue;

      const limit = typeof plan.limit === 'function' ? computedLimit(plan, ctx) : plan.limit;
      const record = this.storage.increment(this.generateKey(ctx, tracker, plan.name), plan.ttl);

      if (isThenable(record)) {
        return Promise.resolve(record).then((r) => {
          this.count(ctx, { limit, ttl: plan.ttl, record: r }, outcomes);

          return this.check(ctx, plans, tracker, i + 1, outcomes);
        });
      }

      this.count(ctx, { limit, ttl: plan.ttl, record }, outcomes);
    }

    // Only an HTTP route's response carries them: not a resolver (whose request may run many),
    // a gateway message or a microservice message (an RpcContext's header() reads one).
    if (this.options.headers !== false && outcomes.length > 0 && ctx instanceof Context)
      this.setHeaders(ctx, outcomes);

    return true;
  }

  private count(_ctx: Context, outcome: Outcome, outcomes: Outcome[]): void {
    outcomes.push(outcome);

    if (outcome.record.totalHits > outcome.limit) {
      const retryAfter = Math.max(1, secondsUntil(outcome.record.timeToExpire));
      const headers = this.headers(outcomes, outcome);

      headers['retry-after'] = String(retryAfter);
      throw new ThrottlerException(this.options.errorMessage ?? 'Too Many Requests', { headers });
    }
  }

  /**
   * RateLimit-* headers (IETF draft-ietf-httpapi-ratelimit-headers): Limit, Remaining and
   * Reset describe the limit closest to running out; Policy lists every limit applied.
   */
  private headers(outcomes: Outcome[], decisive: Outcome): Record<string, string> {
    return {
      'ratelimit-limit': String(decisive.limit),
      'ratelimit-remaining': String(Math.max(0, decisive.limit - decisive.record.totalHits)),
      'ratelimit-reset': String(secondsUntil(decisive.record.timeToExpire)),
      'ratelimit-policy': policy(outcomes),
    };
  }

  private setHeaders(ctx: Context, outcomes: Outcome[]): void {
    let decisive = outcomes[0]!;

    for (const o of outcomes) {
      const remaining = o.limit - o.record.totalHits;
      const best = decisive.limit - decisive.record.totalHits;

      if (
        remaining < best ||
        (remaining === best && o.record.timeToExpire > decisive.record.timeToExpire)
      ) {
        decisive = o;
      }
    }

    // Set one by one (no intermediate object): this runs on every allowed request.
    ctx
      .header('ratelimit-limit', String(decisive.limit))
      .header(
        'ratelimit-remaining',
        String(Math.max(0, decisive.limit - decisive.record.totalHits)),
      )
      .header('ratelimit-reset', String(secondsUntil(decisive.record.timeToExpire)))
      .header('ratelimit-policy', policy(outcomes));
  }

  /** The route's throttlers with @Throttle/@SkipThrottle applied; computed once per route. */
  private plansFor(route: RouteInfo): Plan[] {
    let plans = this.plans.get(route);

    if (plans) return plans;

    const meta = route.metadata;
    const known = new Set(this.options.throttlers.map((t) => t.name));

    for (const key of meta.keys()) {
      const name =
        typeof key === 'symbol'
          ? key.description?.match(/^bunavel:throttle:limit:(.*)$/)?.[1]
          : undefined;

      if (name !== undefined && !known.has(name)) {
        console.warn(
          `[bunavel] @Throttle({ ${name} }) on ${route.method} ${route.path}: no throttler named '${name}' ` +
            `is configured (have: ${[...known].join(', ')})`,
        );
      }
    }

    plans = [];

    for (const t of this.options.throttlers) {
      // Method beats class; at each level a named skip beats an all-skip.
      const skip =
        (meta.get(skipKey(t.name, 'method')) ??
          meta.get(skipAllKey('method')) ??
          meta.get(skipKey(t.name, 'class')) ??
          meta.get(skipAllKey('class'))) === true;

      if (skip) continue;

      const override = meta.get(throttleKey(t.name)) as ThrottleOverride | undefined;

      plans.push({
        name: t.name,
        limit: override?.limit ?? t.limit,
        ttl: override?.ttl ?? t.ttl,
        skipIf: t.skipIf,
      });
    }

    this.plans.set(route, plans);

    return plans;
  }
}
