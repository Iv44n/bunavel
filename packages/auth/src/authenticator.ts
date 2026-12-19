import type { RequestContext, User } from '@bunavel/http';
import type { Awaitable } from './auth.types';

/**
 * Turns a request into a user (or nothing). Back it with sessions, JWTs,
 * API keys or Better Auth; AuthGuard and Gate only talk to this.
 */
export abstract class Authenticator {
  abstract authenticate(ctx: RequestContext): Awaitable<User | null | undefined>;
  /**
   * What AuthGuard throws when a protected route has no user, e.g. a 401 carrying a
   * `WWW-Authenticate` challenge. Undefined (or no method): a plain UnauthorizedException.
   */
  challenge?(ctx: RequestContext): Error | undefined;
}
