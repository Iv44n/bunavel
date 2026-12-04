import type { RequestContext, User } from '@bunavel/http';

type Awaitable<T> = T | Promise<T>;

/**
 * Turns a request into a user (or nothing). Back it with sessions, JWTs,
 * API keys or Better Auth; AuthGuard and Gate only talk to this.
 */
export abstract class Authenticator {
  abstract authenticate(ctx: RequestContext): Awaitable<User | null | undefined>;
}

/**
 * Resolve ctx.user once per request: guards and the Gate share the result,
 * so stacking AuthGuard and @Can() never authenticates twice.
 */
export function resolveUser(
  ctx: RequestContext,
  authenticator: Authenticator,
): Promise<User | undefined> {
  try {
    return Promise.resolve(lookupUser(ctx, authenticator));
  } catch (error) {
    return Promise.reject(error);
  }
}

/**
 * resolveUser without the Promise when nothing async happens: a synchronous
 * authenticator (API key map, already-verified JWT) costs no microtasks, which
 * keeps guard-protected routes on the compiler's promise-free fast path.
 * May throw synchronously if the authenticator does.
 * @internal First-party packages only.
 */
export function lookupUser(
  ctx: RequestContext,
  authenticator: Authenticator,
): Awaitable<User | undefined> {
  if (ctx.user !== undefined) return ctx.user;
  // Share the in-flight lookup (and a settled "anonymous"): concurrent gate checks
  // must not see "anonymous" while the first one is still authenticating.
  const known = lookups.get(ctx);
  if (known !== undefined) return known === ANONYMOUS ? undefined : known;
  const result: unknown = authenticator.authenticate(ctx);
  if (!isThenable(result)) return settle(ctx, result);
  // Any thenable (Prisma/Drizzle/Knex queries...), not just native promises: it must be awaited, not taken as the user.
  const lookup = Promise.resolve(result).then((value) => settle(ctx, value));
  lookups.set(ctx, lookup);
  // A failed lookup is not remembered as "anonymous": the error propagates and a retry can succeed.
  lookup.catch(() => lookups.delete(ctx));
  return lookup;
}

function settle(ctx: RequestContext, value: unknown): User | undefined {
  const user = asUser(value);
  if (user !== undefined) {
    ctx.user = user;
    lookups.delete(ctx);
  } else lookups.set(ctx, ANONYMOUS);
  return user;
}

/** Only plain objects count as users: false, '', 0, null, undefined and arrays (e.g. empty query rows) are anonymous. */
export function asUser(value: unknown): User | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) && !isThenable(value)
    ? (value as User)
    : undefined;
}

/** @internal Promise-like check: native promises and library thenables alike. */
export function isThenable(value: unknown): value is PromiseLike<unknown> {
  return (
    (typeof value === 'object' || typeof value === 'function') &&
    value !== null &&
    typeof (value as { then?: unknown }).then === 'function'
  );
}

type Lookup = Promise<User | undefined> | typeof ANONYMOUS;
const ANONYMOUS: unique symbol = Symbol.for('bunavel:auth:anonymous');
/**
 * Per-request lookup state, kept off ctx.state so the common path allocates nothing.
 * Registered globally so duplicate copies of this package share it (one authenticate per request).
 */
const LOOKUPS = Symbol.for('bunavel:auth:lookups');
const registry = globalThis as { [LOOKUPS]?: WeakMap<RequestContext, Lookup> };
const lookups: WeakMap<RequestContext, Lookup> = (registry[LOOKUPS] ??= new WeakMap());
