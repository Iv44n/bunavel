import { SetMetadata, type Context, type RequestContext } from '@bunavel/http';
import { CACHE_KEY } from '../redis.constants';
import type { CacheContextFn } from '../redis.types';

/**
 * The key `CacheInterceptor` stores a route's response under, in place of the default (the
 * path and the sorted query). A function computes it for each request:
 *
 *   @CacheKey((ctx: Ctx<'/cats/:id'>) => `cat:${ctx.params.id}`)
 *
 * A fixed key serves every request of the route the same response, whatever its query.
 */
export function CacheKey<C extends RequestContext = Context>(
  key: string | CacheContextFn<string, C>,
) {
  if (typeof key !== 'function' && (typeof key !== 'string' || key === ''))
    throw new TypeError('@CacheKey(): the key must be a non-empty string or a function');

  return SetMetadata(CACHE_KEY, key);
}
