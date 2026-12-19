import type { AuthContext } from '../auth.types';
import { connectionParam } from './connection-param.util';
import { readHeader } from './read-header.util';

/**
 * A request cookie, whatever the transport: `ctx.cookies` on an HTTP route, a resolver or a
 * gateway (the upgrade request's), then a graphql-ws operation's `connectionParams.cookie`
 * (any case); on a microservice message, its `cookie` header. An empty value counts as none.
 *
 *   const session = readCookie(ctx, 'sid');
 */
export function readCookie(ctx: AuthContext, name: string): string | undefined {
  const cookies = (ctx as { cookies?: { get?: (name: string) => string | null } }).cookies;
  const own =
    typeof cookies?.get === 'function'
      ? cookies.get(name) || undefined
      : parsed(readHeader(ctx, 'cookie'), name);

  return own ?? parsed(connectionParam(ctx, 'cookie'), name);
}

function parsed(header: string | undefined, name: string): string | undefined {
  return header ? new Bun.CookieMap(header).get(name) || undefined : undefined;
}
