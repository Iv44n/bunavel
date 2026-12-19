import type { User } from '@bunavel/http';
import type { AuthContext, Awaitable } from './auth.types';
import type { Authenticator } from './authenticator';
import { asRequestContext } from './utils/as-request-context.util';
import { asUser } from './utils/as-user.util';
import { isThenable } from './utils/is-thenable.util';

/**
 * Resolve ctx.user once per request: guards and the Gate share the result,
 * so stacking AuthGuard and @Can() never authenticates twice. Any transport's context
 * works: a resolver's (shared by its operation), a gateway message's (its connection's
 * user), a microservice message's.
 */
export function resolveUser(
  ctx: AuthContext,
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
  ctx: AuthContext,
  authenticator: Authenticator,
): Awaitable<User | undefined> {
  if (ctx.user !== undefined) return ctx.user;

  // Share the in-flight lookup (and a settled "anonymous"): concurrent gate checks
  // must not see "anonymous" while the first one is still authenticating. A resolver's
  // context (one per field call) shares its request's: parallel fields authenticate once.
  const key: object = (ctx as { http?: object }).http ?? ctx;
  const known = lookups.get(key);

  if (known !== undefined) return known === ANONYMOUS ? undefined : known;

  const result: unknown = authenticator.authenticate(asRequestContext(ctx));

  if (!isThenable(result)) return settle(ctx, key, result);

  // Any thenable (Prisma/Drizzle/Knex queries...), not just native promises: it must be awaited, not taken as the user.
  const lookup = Promise.resolve(result).then((value) => settle(ctx, key, value));

  lookups.set(key, lookup);
  // A failed lookup is not remembered as "anonymous": the error propagates and a retry can succeed.
  lookup.catch(() => lookups.delete(key));

  return lookup;
}

function settle(ctx: AuthContext, key: object, value: unknown): User | undefined {
  const user = asUser(value);

  if (user !== undefined) {
    ctx.user = user;
    lookups.delete(key);
  } else lookups.set(key, ANONYMOUS);

  return user;
}

type Lookup = Promise<User | undefined> | typeof ANONYMOUS;
const ANONYMOUS: unique symbol = Symbol.for('bunavel:auth:anonymous');
/**
 * Per-request lookup state, kept off ctx.state so the common path allocates nothing.
 * Registered globally so duplicate copies of this package share it (one authenticate per request).
 */
const LOOKUPS = Symbol.for('bunavel:auth:lookups');
const registry = globalThis as { [LOOKUPS]?: WeakMap<object, Lookup> };
const lookups: WeakMap<object, Lookup> = (registry[LOOKUPS] ??= new WeakMap());
