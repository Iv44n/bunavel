import type { RequestContext, User } from '@bunavel/http';
import { session } from '../session';

type Awaitable<T> = T | Promise<T>;

export interface SessionAuthOptions<Id> {
  /** The session key holding the user's id. Default `'userId'`. */
  key?: string;
  /** Loads the user from their id (null when gone: the session is treated as anonymous). */
  load: (id: Id, ctx: RequestContext) => Awaitable<User | null | undefined>;
}

/**
 * An `authenticate` function for AuthModule backed by the session: the user whose id
 * `login()` stored. A request without a session cookie never touches the store.
 *
 *   AuthModule.forRoot({ authenticate: sessionAuthenticator({ load: (id) => users.find(id) }) })
 */
export function sessionAuthenticator<Id = string>(
  options: SessionAuthOptions<Id>,
): (ctx: RequestContext) => Promise<User | null> {
  const key = options.key ?? 'userId';

  return async (ctx) => {
    const s = session<Record<string, unknown>>(ctx);

    if (s.id === undefined) return null; // no session cookie: nothing to look up

    const id = await s.get(key);

    if (id === undefined || id === null) return null;

    return (await options.load(id as Id, ctx)) ?? null;
  };
}

/**
 * Signs a user in: a new session id (against session fixation), then their id under `key`.
 */
export async function login(ctx: RequestContext, userId: unknown, key = 'userId'): Promise<void> {
  const s = session<Record<string, unknown>>(ctx);

  await s.regenerate();
  await s.set(key, userId);
}

/** Signs out: the session is destroyed and its cookie cleared. */
export async function logout(ctx: RequestContext): Promise<void> {
  await session(ctx).destroy();
}
