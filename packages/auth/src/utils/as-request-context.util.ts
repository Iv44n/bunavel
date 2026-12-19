import type { RequestContext } from '@bunavel/http';
import type { AuthContext } from '../auth.types';

/**
 * An Authenticator's methods (and jwtAuthenticator's `toUser`) are typed for a RequestContext,
 * and are handed the guard's context on every transport. Only part of a RequestContext is
 * there off HTTP:
 * - a GqlExecutionContext has `req`, `headers`, `cookies`, `state`, `user`, `ip()`, `route`
 *   (the resolver's), but no `params`, `query` or response methods;
 * - a WsContext has the upgrade request's `req`, `headers` and `cookies`, plus `state`, `user`,
 *   `ip()` and `route` (the message's), and no `query` or response methods;
 * - an RpcContext has `state`, `user` and `route` only: no `req`, `headers`, `cookies`, `ip()`
 *   or `query`.
 * readHeader() and readCookie() read credentials from all of them. @internal
 */
export function asRequestContext(ctx: AuthContext): RequestContext {
  return ctx as RequestContext;
}
