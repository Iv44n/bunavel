import type { RequestContext, User } from '@bunavel/http';
import { SESSION } from './auth.constants';
import { requestOfUser } from './better-auth.state';
import type { AuthModuleOptions } from './interfaces/auth-module-options.interface';
import type { BetterAuthLike } from './interfaces/better-auth-like.interface';
import { asSessionResult } from './utils/as-session-result.util';
import { basePathOf } from './utils/base-path-of.util';
import { credentialHeaders } from './utils/credential-headers.util';
import { hasStatus } from './utils/has-status.util';
import { parseSetCookie } from './utils/parse-set-cookie.util';

/**
 * AuthModule options backed by Better Auth: its handler is mounted at its
 * basePath (default /api/auth) and its session resolves ctx.user. Prefer
 * BetterAuthModule, which also provides BetterAuthPermissions.
 *
 * Off HTTP the session comes from the same credentials: a gateway's upgrade request, a
 * graphql-ws operation's `connectionParams` (`cookie`, or `authorization` with the bearer
 * plugin), a microservice message's `cookie` or `authorization` header.
 */
export function betterAuth(auth: BetterAuthLike): AuthModuleOptions {
  return {
    async authenticate(ctx: RequestContext) {
      let headers: Headers | null;
      let result: { user: unknown; session: unknown } | null;

      try {
        ({ headers, response: result } = asSessionResult(
          await auth.api.getSession({ headers: credentialHeaders(ctx), returnHeaders: true }),
        ));
      } catch (error) {
        // Better Auth throws UNAUTHORIZED when a session vanished mid-refresh: that's anonymous, not a 500.
        if (hasStatus(error, 'UNAUTHORIZED')) return null;

        throw error;
      }

      // getSession rolls the session (and refreshes its cookie cache) via Set-Cookie;
      // forward those through ctx.cookies so they reach the response. A gateway or
      // microservice message has no response to set them on.
      const cookies = (ctx as { cookies?: RequestContext['cookies'] }).cookies;

      if (cookies)
        for (const line of headers?.getSetCookie() ?? []) cookies.set(parseSetCookie(line));

      if (!result || typeof result.user !== 'object' || result.user === null) return null;

      ctx.state.set(SESSION, result.session);
      const user = { ...result.user };

      requestOfUser.set(user, ctx);

      return user as User;
    },
    mount: { path: basePathOf(auth.options), fetch: (req) => auth.handler(req) },
  };
}
