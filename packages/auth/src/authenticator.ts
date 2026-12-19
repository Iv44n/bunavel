import type { RequestContext, User } from '@bunavel/http';
import type { Awaitable } from './auth.types';

/**
 * Turns a request into a user (or nothing). Back it with sessions, JWTs,
 * API keys or Better Auth; AuthGuard and Gate only talk to this.
 *
 * Its methods get the guard's context on every transport: an HTTP Context, a resolver's
 * GqlExecutionContext, a gateway's WsContext or a microservice's RpcContext. Read credentials
 * with `readHeader(ctx, name)` and `readCookie(ctx, name)` to support them all (a graphql-ws
 * operation's connectionParams, a gateway's upgrade request, a message's headers).
 */
export abstract class Authenticator {
  abstract authenticate(ctx: RequestContext): Awaitable<User | null | undefined>;
  /**
   * What AuthGuard throws when a protected route has no user, e.g. a 401 carrying a
   * `WWW-Authenticate` challenge. Undefined (or no method): a plain UnauthorizedException.
   */
  challenge?(ctx: RequestContext): Error | undefined;
}
