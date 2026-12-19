import { isUpgradeRoute } from '@bunavel/http/internal';
import type { AuthContext } from '../auth.types';

/**
 * A query parameter of the WebSocket upgrade request behind `ctx`: a gateway's upgrade or one
 * of its messages, a graphql-ws operation. Undefined on any other request, so a token in the
 * URL is only taken where a browser has no other way to send one. The route decides, not the
 * request's headers (anyone can send `Upgrade: websocket` to any route). @internal
 */
export function upgradeQuery(ctx: AuthContext, name: string): string | undefined {
  const req = upgradeRequest(ctx);

  return req ? new URL(req.url).searchParams.get(name) || undefined : undefined;
}

function upgradeRequest(ctx: AuthContext): Request | undefined {
  const c = ctx as {
    getType?: () => unknown;
    route?: unknown;
    http?: { route?: unknown };
    req?: unknown;
  };
  // A gateway message, or the route an HTTP Context (a resolver's: its operation's) serves.
  const upgraded =
    (typeof c.getType === 'function' && c.getType() === 'ws') ||
    isUpgradeRoute(c.http?.route ?? c.route);

  if (!upgraded) return undefined;

  let req: unknown;

  try {
    req = c.req;
  } catch {
    return undefined;
  }

  // On the upgrade route itself, a plain GET (answered 426) isn't an upgrade either.
  return req instanceof Request &&
    req.method === 'GET' &&
    req.headers.get('upgrade')?.toLowerCase() === 'websocket'
    ? req
    : undefined;
}
