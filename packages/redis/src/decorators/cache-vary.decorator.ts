import { SetMetadata, type Context, type RequestContext } from '@bunavel/http';
import type { CacheVaryOptions } from '../interfaces/cache-vary-options.interface';
import { CACHE_VARY } from '../redis.constants';

/**
 * Adds request headers, or a value of the request, to the key `CacheInterceptor` stores a
 * route's response under, for responses that depend on them:
 *
 *   @CacheVary({ headers: ['accept-language'] })
 *   @CacheVary({ by: (ctx) => ctx.user?.id })   // one entry per user
 *
 * It extends the default key and a `@CacheKey()` alike. A route with `by` caches requests
 * with credentials too (see `@CacheAuthorized()`): its key tells requesters apart.
 */
export function CacheVary<C extends RequestContext = Context>(options: CacheVaryOptions<C>) {
  const headers = (options.headers ?? []).map((h) => {
    if (typeof h !== 'string' || h === '')
      throw new TypeError('@CacheVary(): headers must be non-empty header names');

    return h.toLowerCase();
  });

  if (options.by !== undefined && typeof options.by !== 'function')
    throw new TypeError('@CacheVary(): by must be a function');

  return SetMetadata(CACHE_VARY, { headers, by: options.by });
}
