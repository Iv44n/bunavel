import { SetMetadata, type Context } from '@bunavel/http';

/** A limit per request: a number, or computed from the request (per-plan limits). */
export type Limit = number | ((ctx: Context) => number);

/** Overrides for one named throttler on a route or controller. */
export interface ThrottleOverride {
  limit?: Limit;
  /** Window in ms. */
  ttl?: number;
}

/** @internal Metadata keys, one per throttler name, so class and method overrides merge by name. */
export const throttleKey = (name: string): symbol => Symbol.for(`bunavel:throttle:limit:${name}`);
/** Where a skip was declared: a method's skip always wins over its controller's. */
export type SkipLevel = 'class' | 'method';
/** @internal Skip of one named throttler, per level. */
export const skipKey = (name: string, level: SkipLevel): symbol =>
  Symbol.for(`bunavel:throttle:skip:${level}:${name}`);
/** @internal Skip of every throttler, per level. */
export const skipAllKey = (level: SkipLevel): symbol =>
  Symbol.for(`bunavel:throttle:skip-all:${level}`);

type Decorator = (
  target: unknown,
  ctx: ClassDecoratorContext | ClassMethodDecoratorContext,
) => void;

function many(pairs: Array<[unknown, unknown]>): Decorator {
  return (target, ctx) => {
    for (const [key, value] of pairs) SetMetadata(key, value)(target, ctx);
  };
}

/**
 * Override named limits for a controller or route (Nest's @Throttle). A method's override
 * replaces its controller's for the same name; other names keep their configured values.
 *
 *   @Throttle({ default: { limit: 3, ttl: minutes(1) } })
 *   @Throttle({ short: { limit: 1 }, long: { limit: (ctx) => (ctx.user ? 1000 : 100) } })
 */
export function Throttle(overrides: Record<string, ThrottleOverride>): Decorator {
  const names = Object.keys(overrides);
  if (names.length === 0) throw new Error('@Throttle() needs at least one named limit');
  for (const [name, o] of Object.entries(overrides)) {
    if (o.ttl !== undefined) checkTtl(o.ttl, `@Throttle({ ${name} })`);
    if (typeof o.limit === 'number') checkLimit(o.limit, `@Throttle({ ${name} })`);
  }
  return many(names.map((name): [unknown, unknown] => [throttleKey(name), overrides[name]]));
}

/**
 * Skip rate limiting for a controller or route. With no argument every throttler is
 * skipped (unlike Nest, where it skips only the one named 'default'). Pass names to skip
 * some, and `false` to re-enable on a method what its controller skips. A method's
 * decorator wins over its controller's, named or not; then a named skip wins over an
 * all-skip at the same level:
 *
 *   @SkipThrottle()                    // all
 *   @SkipThrottle({ short: true })     // just 'short'
 *   @SkipThrottle(false)               // on a method: undo the controller's skip
 */
export function SkipThrottle(skip: boolean | Record<string, boolean> = true): Decorator {
  return (target, ctx) => {
    const level: SkipLevel = ctx.kind === 'class' ? 'class' : 'method';
    const pairs: Array<[unknown, unknown]> =
      typeof skip === 'boolean'
        ? [[skipAllKey(level), skip]]
        : Object.entries(skip).map(([name, value]) => [skipKey(name, level), value]);
    many(pairs)(target, ctx);
  };
}

/** @internal */
export function checkTtl(ttl: unknown, where: string): void {
  if (typeof ttl !== 'number' || !Number.isFinite(ttl) || ttl <= 0) {
    throw new RangeError(`${where}: ttl must be a positive number of ms, got ${String(ttl)}`);
  }
}

/** @internal */
export function checkLimit(limit: unknown, where: string): void {
  if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 0) {
    throw new RangeError(`${where}: limit must be an integer >= 0, got ${String(limit)}`);
  }
}

/** ms helpers, as in @nestjs/throttler: `ttl: minutes(1)`. */
export const seconds = (n: number): number => n * 1000;
export const minutes = (n: number): number => n * 60_000;
export const hours = (n: number): number => n * 3_600_000;
export const days = (n: number): number => n * 86_400_000;
