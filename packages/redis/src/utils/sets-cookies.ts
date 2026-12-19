import type { Context } from '@bunavel/http';

/**
 * Whether the route changed the request's cookies, which Bun adds to the response as
 * Set-Cookie on its own (after the route cache sees it). Bun documents toSetCookieHeaders()
 * as the headers that "apply all cookie changes"; that it is empty when nothing changed was
 * probed (Bun 1.5), not documented, so this check is worth re-testing on upgrades.
 */
export function setsCookies(ctx: Context): boolean {
  const cookies: Bun.CookieMap | undefined = ctx.req.cookies;

  return cookies !== undefined && cookies.toSetCookieHeaders().length > 0;
}
