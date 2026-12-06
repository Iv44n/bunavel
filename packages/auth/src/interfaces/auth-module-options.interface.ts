import type { RequestContext, User } from '@bunavel/http';
import type { Awaitable } from '../auth.types';

export interface AuthModuleOptions {
  /** Resolve the request's user, or null/undefined for anonymous requests. */
  authenticate(ctx: RequestContext): Awaitable<User | null | undefined>;
  /**
   * The user's roles, for @Roles(). Default: `user.roles` (an array), or `user.role` split
   * on commas (Better Auth's admin plugin stores several roles as 'admin,user').
   */
  roles?(user: User): readonly string[] | null | undefined;
  /** Serve an auth server (e.g. Better Auth) under a path prefix. */
  mount?: { path: string; fetch(req: Request): Response | Promise<Response> };
}
