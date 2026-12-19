import { inject, Injectable, type InterceptorNext } from '@bunavel/core';
import { appLogger } from '@bunavel/core/internal';
import { Context, type Interceptor, type RouteInfo } from '@bunavel/http';
import type { CachedResponse } from '../interfaces/cached-response.interface';
import type { Captured } from '../interfaces/captured.interface';
import type { HttpCachePlan } from '../interfaces/http-cache-plan.interface';
import { consoleLogger } from '../pubsub/console-logger';
import {
  CACHE_AUTHORIZED,
  CACHE_KEY,
  CACHE_TAGS,
  CACHE_TTL,
  CACHE_VARY,
  HTTP_CACHE_OPTIONS,
  NO_CACHE,
} from '../redis.constants';
import { captureResponse } from '../utils/capture-response';
import { checkTags } from '../utils/check-tags';
import { httpCacheKey } from '../utils/http-cache-key';
import { isCachedResponse } from '../utils/is-cached-response';
import { replayResponse } from '../utils/replay-response';
import { taggedStore } from '../utils/tagged-store';
import { withTimeout } from '../utils/with-timeout';
import { Cache } from './cache.service';
import { MemoryStore } from './memory-store';
import { StoreCoolOff } from './store-cool-off';
import { UncacheableKeys } from './uncacheable-keys';

/** Requests a CacheInterceptor is serving: a second one (global and per route) stands aside. */
const serving = new WeakSet<Context>();

const LEADER = Symbol('leader');

const where = (ctx: Context) => `CacheInterceptor on ${ctx.route.method} ${ctx.route.path}`;

/**
 * Caches the responses of GET routes; HEAD requests are answered from the GET entry. A
 * repeat is answered from the cache without running the handler. Apply it to a route or a
 * controller with `@UseInterceptors(CacheInterceptor)`, or to every route with
 * `app.useGlobalInterceptors(CacheInterceptor)`; `@CacheTTL()`, `@CacheKey()`,
 * `@CacheTags()`, `@CacheVary()`, `@CacheAuthorized()` and `@NoCache()` tune it. On a cache
 * hit, interceptors outside it get the stored Response, not the handler's value: register
 * it outside any interceptor that maps values.
 *
 * Requests that may be someone's own pass through, unless the route opts in: those with
 * an Authorization or Cookie header, or a `ctx.user`. Only successful responses are stored
 * (2xx but 206), not those marked `no-store`, `private` or `no-cache`, setting a cookie,
 * varying on a header the key doesn't hold, or streamed.
 *
 * Concurrent misses of one key run the handler once, through `Cache.wrap()`: the others wait
 * for its response. When it can't be shared (it failed, or isn't cacheable), each runs its
 * own handler, and when the route made it uncacheable, the key skips the cache for a while.
 * A store that fails or stalls past `http.timeout` is logged once and left alone for a
 * cool-off: requests are served without the cache meanwhile.
 */
@Injectable()
export class CacheInterceptor implements Interceptor {
  private readonly cache = inject(Cache);
  private readonly options = inject(HTTP_CACHE_OPTIONS);
  private readonly logger = appLogger('bunavel:cache', consoleLogger);
  private readonly plans = new WeakMap<RouteInfo, HttpCachePlan>();
  private readonly uncacheable = new UncacheableKeys();
  private readonly health = new StoreCoolOff((m) => this.logger.warn(m));
  private warned = false;

  intercept(ctx: Context, next: InterceptorNext): unknown {
    // Registered globally, it also sees microservice and gateway messages and resolvers.
    if (!(ctx instanceof Context)) return next();

    const method = ctx.req.method;

    if (method !== 'GET' && method !== 'HEAD') return next();

    const plan = this.planFor(ctx.route);

    if (plan.off || serving.has(ctx)) return next();

    const h = ctx.req.headers;

    // Possibly someone's own answer (a session cookie, a token, a user a guard found).
    if (!plan.personal && (ctx.user !== undefined || h.has('authorization') || h.has('cookie')))
      return next();

    this.warnUnbounded();
    serving.add(ctx);

    return this.serve(ctx, next, plan, method === 'HEAD').finally(() => serving.delete(ctx));
  }

  private async serve(
    ctx: Context,
    next: InterceptorNext,
    plan: HttpCachePlan,
    head: boolean,
  ): Promise<unknown> {
    const key = await this.keyOf(ctx, plan);

    // A store that just failed or stalled is left alone for a while.
    if (this.health.skipping() || (!head && this.uncacheable.has(key)))
      return this.mark(ctx, 'MISS', await next());

    // HEAD reads the GET entry but never writes it: its handler may answer differently.
    if (head) return this.peek(ctx, next, key);

    const tags = await this.tagsOf(ctx, plan);
    const lead = Promise.withResolvers<CachedResponse | undefined>();
    const elected = Promise.withResolvers<typeof LEADER>();
    // wrap() runs its fn outside this request's call: the fn only hands the work back here,
    // so the handler runs in its own request (its signal, its request-scoped providers).
    const shared = this.cache.wrap<CachedResponse | undefined>(
      key,
      { ttl: plan.ttl, tags, timeout: this.options.timeout },
      () => {
        elected.resolve(LEADER);

        return lead.promise;
      },
    );
    let first: unknown;

    try {
      first = await Promise.race([shared, elected.promise]);
    } catch (error) {
      // The store failed or stalled (reading, or writing another request's response).
      this.health.failed(where(ctx), error);

      return this.mark(ctx, 'MISS', await next());
    }

    if (first === LEADER) return this.lead(ctx, next, plan, key, lead, shared);

    if (isCachedResponse(first)) return this.mark(ctx, 'HIT', replayResponse(first));

    // Joined a request whose response couldn't be shared, or the key holds something else
    // (an app's own entry): run this one's own handler.
    return this.mark(ctx, 'MISS', await next());
  }

  /** A HEAD request: the GET entry, or its own handler, never stored. */
  private async peek(ctx: Context, next: InterceptorNext, key: string): Promise<unknown> {
    let hit: unknown;

    try {
      hit = await withTimeout(this.cache.get(key), this.options.timeout);
    } catch (error) {
      this.health.failed(where(ctx), error);
    }

    if (isCachedResponse(hit)) return this.mark(ctx, 'HIT', replayResponse(hit));

    return this.mark(ctx, 'MISS', await next());
  }

  /** Runs the handler for every request waiting on the key, and stores its response. */
  private async lead(
    ctx: Context,
    next: InterceptorNext,
    plan: HttpCachePlan,
    key: string,
    lead: PromiseWithResolvers<CachedResponse | undefined>,
    shared: Promise<unknown>,
  ): Promise<unknown> {
    let captured: Captured;

    try {
      captured = await captureResponse(await next(), ctx, this.options, plan.varyHeaders);
    } catch (error) {
      // Nothing to share: the requests waiting run their own handlers.
      lead.resolve(undefined);
      throw error;
    }

    lead.resolve(captured.entry);

    // Only when it's the route's doing (private, a cookie, too large...), not a status.
    if (captured.uncacheable === 'route') this.uncacheable.add(key);

    try {
      await shared;
    } catch (error) {
      this.health.failed(where(ctx), error);
    }

    return this.mark(ctx, 'MISS', captured.value);
  }

  private mark(ctx: Context, state: 'HIT' | 'MISS', value: unknown): unknown {
    if (this.options.header !== false) ctx.header(this.options.header, state);

    return value;
  }

  /** Every route key starts with 'http:', apart from the app's own keys. */
  private async keyOf(ctx: Context, plan: HttpCachePlan): Promise<string> {
    const base =
      plan.key === undefined
        ? httpCacheKey(ctx)
        : typeof plan.key === 'function'
          ? await plan.key(ctx)
          : plan.key;

    if (typeof base !== 'string' || base === '')
      throw new TypeError(
        `${where(ctx)}: @CacheKey() must give a non-empty string, got ${String(base)}`,
      );

    let key = `http:${base}`;

    // Each part is JSON-quoted, so a value can't pass for another part.
    for (const name of plan.vary.headers)
      key += `|${name}=${JSON.stringify(ctx.req.headers.get(name))}`;

    if (plan.vary.by) key += `|by=${JSON.stringify((await plan.vary.by(ctx)) ?? null)}`;

    return key;
  }

  private async tagsOf(ctx: Context, plan: HttpCachePlan): Promise<string[]> {
    if (plan.tags === undefined) return [];

    const at = where(ctx);
    const tags = checkTags(typeof plan.tags === 'function' ? await plan.tags(ctx) : plan.tags, at);

    // A route that tags its entries needs a store with tags: a setup error, not a store failure.
    if (tags.length > 0) taggedStore(this.cache.store, at);

    return tags;
  }

  /** Once: a memory store without maxEntries grows with every URL clients ask for. */
  private warnUnbounded(): void {
    if (this.warned) return;

    this.warned = true;
    const store = this.cache.store;

    if (store instanceof MemoryStore && store.maxEntries === Infinity)
      this.logger.warn(
        'CacheInterceptor: the memory cache store has no maxEntries, and route keys come from request URLs; set CacheModule.forRoot({ maxEntries }) to bound its memory',
      );
  }

  private planFor(route: RouteInfo): HttpCachePlan {
    let plan = this.plans.get(route);

    if (plan) return plan;

    const meta = route.metadata;
    const vary = (meta.get(CACHE_VARY) as HttpCachePlan['vary'] | undefined) ?? {
      headers: [],
      by: undefined,
    };

    plan = {
      off: meta.get(NO_CACHE) === true || route.sse === true,
      ttl: (meta.get(CACHE_TTL) as number | undefined) ?? this.options.ttl,
      key: meta.get(CACHE_KEY) as HttpCachePlan['key'],
      tags: meta.get(CACHE_TAGS) as HttpCachePlan['tags'],
      vary,
      varyHeaders: new Set(vary.headers),
      personal: meta.get(CACHE_AUTHORIZED) === true || vary.by !== undefined,
    };
    this.plans.set(route, plan);

    return plan;
  }
}
