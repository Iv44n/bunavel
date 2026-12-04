import type { RequestContext } from '@bunavel/http';
import type { AuthModuleOptions } from './auth.module';

/**
 * The slice of a Better Auth instance bunavel uses. Structural, so
 * `better-auth` stays an optional peer dependency.
 */
export interface BetterAuthLike<S extends { user: unknown; session: unknown } = { user: unknown; session: unknown }> {
  handler(req: Request): Promise<Response>;
  api: { getSession(input: { headers: Headers; returnHeaders: true }): Promise<{ headers: Headers | null; response: S | null }> };
  /** Better Auth's options; only `basePath` is read. */
  options: unknown;
}

/**
 * Bun.Cookie.parse keeps the value percent-encoded while CookieMap encodes it
 * again on output, which would double-encode Better Auth's signed token (and
 * log the user out on the next request). Decode once so it round-trips exactly.
 */
function parseSetCookie(line: string): Bun.Cookie {
  const cookie = Bun.Cookie.parse(line);
  try {
    cookie.value = decodeURIComponent(cookie.value);
  } catch {
    // Not valid percent-encoding: keep it as-is.
  }
  return cookie;
}

function isUnauthorized(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'status' in error && (error.status === 'UNAUTHORIZED' || error.status === 401);
}

function basePathOf(options: unknown): string {
  const basePath = typeof options === 'object' && options !== null && 'basePath' in options ? options.basePath : undefined;
  return typeof basePath === 'string' && basePath !== '' ? basePath : '/api/auth';
}

const SESSION = Symbol.for('bunavel:auth:better-auth-session');

/**
 * AuthModule options backed by Better Auth: its handler is mounted at its
 * basePath (default /api/auth) and its session resolves ctx.user.
 *
 *   AuthModule.forRoot({ ...betterAuth(auth) })
 */
export function betterAuth<S extends { user: unknown; session: unknown }>(auth: BetterAuthLike<S>): AuthModuleOptions {
  return {
    async authenticate(ctx: RequestContext) {
      let headers: Headers | null;
      let result: S | null;
      try {
        ({ headers, response: result } = await auth.api.getSession({ headers: ctx.headers, returnHeaders: true }));
      } catch (error) {
        // Better Auth throws UNAUTHORIZED when a session vanished mid-refresh: that's anonymous, not a 500.
        if (isUnauthorized(error)) return null;
        throw error;
      }
      // getSession rolls the session (and refreshes its cookie cache) via Set-Cookie;
      // forward those through ctx.cookies so they reach the response.
      for (const line of headers?.getSetCookie() ?? []) ctx.cookies.set(parseSetCookie(line));
      if (!result) return null;
      ctx.state.set(SESSION, result.session);
      return result.user as never;
    },
    mount: { path: basePathOf(auth.options), fetch: (req) => auth.handler(req) },
  };
}

/** The Better Auth session for this request, once ctx.user has been resolved. */
export function currentSession<S = unknown>(ctx: RequestContext): S | undefined {
  return ctx.state.get(SESSION) as S | undefined;
}
