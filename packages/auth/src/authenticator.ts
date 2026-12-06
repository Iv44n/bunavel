import type { RequestContext, User } from '@bunavel/http';
import type { Awaitable } from './auth.types';

/**
 * Turns a request into a user (or nothing). Back it with sessions, JWTs,
 * API keys or Better Auth; AuthGuard and Gate only talk to this.
 */
export abstract class Authenticator {
  abstract authenticate(ctx: RequestContext): Awaitable<User | null | undefined>;
}
