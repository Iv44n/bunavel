import type { Context } from '@bunavel/http';

/**
 * The route cache's default key: the API version a versioned route answers, the host, the
 * path and the query with its parameters sorted, so `?b=2&a=1` and `?a=1&b=2` share an entry.
 * The host is part of it because stored headers (Location, Link) may name it. The version
 * comes first and JSON-quoted, so no path can pass for it ('/items/latest@1' and
 * '/items/latest' at version 1 are two keys). GET and HEAD share it: a HEAD answer is the
 * GET answer without its body.
 */
export function httpCacheKey(ctx: Context): string {
  const url = new URL(ctx.req.url);

  url.searchParams.sort();
  const query = url.searchParams.toString();
  const version = ctx.route.version === undefined ? '' : `v=${JSON.stringify(ctx.route.version)}|`;

  return `${version}${url.host}${url.pathname}${query === '' ? '' : `?${query}`}`;
}
