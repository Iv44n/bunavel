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
export function resolveUser(ctx: RequestContext, authenticator: Authenticator): Promise<User | undefined> {
  if (ctx.user !== undefined) return Promise.resolve(ctx.user);
  // Share the in-flight lookup: concurrent gate checks must not see "anonymous"
  // while the first one is still authenticating.
  const pending = ctx.state.get(RESOLVING) as Promise<User | undefined> | undefined;
  if (pending) return pending;
  const lookup = (async () => {
    const user = asUser(await authenticator.authenticate(ctx));
    if (user !== undefined) ctx.user = user;
    return user;
  })();
  ctx.state.set(RESOLVING, lookup);
  // A failed lookup is not remembered as "anonymous": the error propagates and a retry can succeed.
  lookup.catch(() => ctx.state.delete(RESOLVING));
  return lookup;
}

/** Only objects count as users: false, '', 0, null and undefined are anonymous. */
export function asUser(value: unknown): User | undefined {
  return typeof value === 'object' && value !== null ? (value as User) : undefined;
}

const RESOLVING = Symbol.for('bunavel:auth:resolving');
