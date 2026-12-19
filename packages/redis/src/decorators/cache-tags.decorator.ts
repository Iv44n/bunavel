import { SetMetadata, type Context, type RequestContext } from '@bunavel/http';
import { CACHE_TAGS } from '../redis.constants';
import type { CacheContextFn } from '../redis.types';
import { checkTags } from '../utils/check-tags';

/**
 * Tags `CacheInterceptor` stores a route's response under, so `cache.invalidateTags()`
 * removes it. A function computes them for each request:
 *
 *   @CacheTags((ctx: Ctx<'/users/:id'>) => [`user:${ctx.params.id}`])
 *
 * Needs a cache store with tag support (MemoryStore and RedisStore have it).
 */
export function CacheTags<C extends RequestContext = Context>(
  tags: readonly string[] | CacheContextFn<readonly string[], C>,
) {
  const value = typeof tags === 'function' ? tags : checkTags(tags, '@CacheTags()');

  return SetMetadata(CACHE_TAGS, value);
}
