import {
  Injectable,
  InjectionToken,
  Module,
  inject,
  type DynamicModule,
  type ModuleImport,
  type Token,
} from '@bunavel/core';
import {
  TooManyRequestsException,
  type CanActivate,
  type Context,
  type RouteInfo,
} from '@bunavel/http';
import {
  checkLimit,
  checkTtl,
  skipAllKey,
  skipKey,
  throttleKey,
  type Limit,
  type ThrottleOverride,
} from './decorators';
import { clientIp, type TrustProxy } from './ip';
import { MemoryThrottlerStorage, ThrottlerStorage, type ThrottlerRecord } from './storage';

type Awaitable<T> = T | Promise<T>;

/** One named limit: at most `limit` requests per `ttl` ms, per client and route. */
export interface ThrottlerOptions {
  /** Default 'default'. Refer to it in @Throttle({ name: ... }) and @SkipThrottle({ name: true }). */
  name?: string;
  limit: Limit;
  /** Window in ms (`seconds(10)`, `minutes(1)`). */
  ttl: number;
  /** Skip just this limit for some requests. */
  skipIf?: (ctx: Context) => boolean;
}

export interface ThrottlerModuleOptions {
  /** One or more named limits; every one applies (the strictest decides). */
  throttlers: ThrottlerOptions[];
  /** Default: a MemoryThrottlerStorage. Use RedisThrottlerStorage for several instances. */
  storage?: ThrottlerStorage;
  /**
   * Who a request counts against. Default: the client IP (see `trustProxy`). Return a user
   * id, an API key's id, etc.; return undefined to fall back to the IP.
   */
  getTracker?: (ctx: Context) => Awaitable<string | undefined>;
  /** Which proxy headers to trust for the client IP. Default false: the socket address only. */
  trustProxy?: TrustProxy;
  /** IPv6 clients are grouped by this prefix length. Default 64; false keys by full address. */
  ipv6Subnet?: number | false;
  /** Skip rate limiting for some requests (health checks, internal callers). */
  skipIf?: (ctx: Context) => boolean;
  /** Send RateLimit-* headers on allowed requests. Default true (429s always carry them). */
  headers?: boolean;
  /** 429 message. Default 'Too Many Requests'. */
  errorMessage?: string;
}

/** Normalized options, as ThrottlerGuard reads them: `inject(THROTTLER_OPTIONS)`. */
export type ResolvedThrottlerOptions = Omit<ThrottlerModuleOptions, 'throttlers'> & {
  throttlers: Array<ThrottlerOptions & { name: string }>;
};

export const THROTTLER_OPTIONS = new InjectionToken<ResolvedThrottlerOptions>('THROTTLER_OPTIONS');

/** The 429 ThrottlerGuard throws: carries Retry-After and RateLimit-* headers. */
export class ThrottlerException extends TooManyRequestsException {}

function resolveOptions(
  input: ThrottlerModuleOptions | ThrottlerOptions[],
): ResolvedThrottlerOptions {
  const options = Array.isArray(input) ? { throttlers: input } : input;
  if (!Array.isArray(options.throttlers) || options.throttlers.length === 0) {
    throw new Error(
      'ThrottlerModule: give at least one throttler, e.g. [{ limit: 10, ttl: 60_000 }]',
    );
  }
  const seen = new Set<string>();
  const throttlers = options.throttlers.map((t) => {
    const name = t.name ?? 'default';
    if (seen.has(name)) throw new Error(`ThrottlerModule: duplicate throttler name '${name}'`);
    seen.add(name);
    checkTtl(t.ttl, `ThrottlerModule '${name}'`);
    if (typeof t.limit !== 'function') checkLimit(t.limit, `ThrottlerModule '${name}'`);
    return { ...t, name };
  });
  const subnet = options.ipv6Subnet;
  if (
    subnet !== undefined &&
    subnet !== false &&
    !(Number.isInteger(subnet) && subnet >= 1 && subnet <= 128)
  ) {
    throw new RangeError(
      `ThrottlerModule: ipv6Subnet must be 1-128 or false, got ${String(subnet)}`,
    );
  }
  const trust = options.trustProxy;
  if (typeof trust === 'number' && !(Number.isInteger(trust) && trust >= 0)) {
    throw new RangeError(
      `ThrottlerModule: trustProxy must be a whole number of proxies, got ${trust}`,
    );
  }
  return { ...options, throttlers };
}

/** One throttler as it applies to a route (decorators resolved). */
type Plan = {
  name: string;
  limit: Limit;
  ttl: number;
  skipIf: ((ctx: Context) => boolean) | undefined;
};

/** What one throttler said about this request, for the headers. */
type Outcome = { limit: number; ttl: number; record: ThrottlerRecord };

const isThenable = <T>(value: T | PromiseLike<T>): value is PromiseLike<T> =>
  typeof (value as { then?: unknown } | null)?.then === 'function';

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

const secondsUntil = (ms: number) => Math.max(0, Math.ceil(ms / 1000));

/**
 * Enforces the configured limits (Nest's ThrottlerGuard). Apply app-wide with
 * `app.useGlobalGuards(ThrottlerGuard)` or per controller with `@UseGuards(ThrottlerGuard)`.
 * Stays synchronous with the memory store and a synchronous tracker.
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
    if (this.options.skipIf?.(ctx)) return true;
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
    return `${throttlerName}:${ctx.route.method}:${ctx.route.path}:${tracker}`;
  }

  private ipTracker(ctx: Context): string {
    // No address (a Unix socket, app.handle()): one shared bucket, rather than no limit.
    return (
      clientIp(ctx, { trustProxy: this.options.trustProxy, ipv6Subnet: this.options.ipv6Subnet }) ??
      'unknown'
    );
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
      if (plan.skipIf?.(ctx)) continue;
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
    if (this.options.headers !== false && outcomes.length > 0) this.setHeaders(ctx, outcomes);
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
      'ratelimit-policy': outcomes.map((o) => `${o.limit};w=${secondsUntil(o.ttl)}`).join(', '),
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
    for (const [name, value] of Object.entries(this.headers(outcomes, decisive))) {
      ctx.header(name, value);
    }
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

const exports = [THROTTLER_OPTIONS, ThrottlerStorage, ThrottlerGuard];
const storageProvider = {
  provide: ThrottlerStorage,
  inject: [THROTTLER_OPTIONS] as Token[],
  useFactory: (o: ResolvedThrottlerOptions) => o.storage ?? new MemoryThrottlerStorage(),
};

/**
 * Rate limiting, as in @nestjs/throttler. Global: ThrottlerGuard, the store and the options
 * are injectable everywhere. Turn it on with `app.useGlobalGuards(ThrottlerGuard)`.
 *
 *   ThrottlerModule.forRoot([
 *     { name: 'short', ttl: seconds(1), limit: 3 },
 *     { name: 'long', ttl: minutes(1), limit: 100 },
 *   ])
 */
@Module({})
export class ThrottlerModule {
  static forRoot(options: ThrottlerModuleOptions | ThrottlerOptions[]): DynamicModule {
    const resolved = resolveOptions(options);
    return {
      module: ThrottlerModule,
      global: true,
      providers: [
        { provide: THROTTLER_OPTIONS, useValue: resolved },
        storageProvider,
        ThrottlerGuard,
      ],
      exports,
    };
  }

  /**
   * Options from other providers, e.g. a Redis store:
   *
   *   ThrottlerModule.forRootAsync({
   *     inject: [Redis],
   *     useFactory: (redis: Redis) => ({ throttlers: [...], storage: new RedisThrottlerStorage(redis) }),
   *   })
   */
  static forRootAsync(options: {
    imports?: ModuleImport[];
    inject?: Token[];
    useFactory: (...deps: never[]) => Awaitable<ThrottlerModuleOptions | ThrottlerOptions[]>;
  }): DynamicModule {
    const factory = options.useFactory as (
      ...deps: unknown[]
    ) => Awaitable<ThrottlerModuleOptions | ThrottlerOptions[]>;
    return {
      module: ThrottlerModule,
      global: true,
      imports: options.imports ?? [],
      providers: [
        {
          provide: THROTTLER_OPTIONS,
          inject: options.inject ?? [],
          useFactory: async (...deps: unknown[]) => resolveOptions(await factory(...deps)),
        },
        storageProvider,
        ThrottlerGuard,
      ],
      exports,
    };
  }
}
