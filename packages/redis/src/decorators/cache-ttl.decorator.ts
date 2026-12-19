import { SetMetadata } from '@bunavel/http';
import { CACHE_TTL } from '../redis.constants';
import { assertTtl } from '../utils/assert-ttl';

/**
 * How long `CacheInterceptor` keeps a route's response, in seconds (fractions allowed;
 * 0 = no expiry). On a controller, for each of its routes; a route's own wins. Without it,
 * `http.ttl` (60 seconds).
 *
 *   @Get('/cats')
 *   @UseInterceptors(CacheInterceptor)
 *   @CacheTTL(30)
 *   list() {}
 */
export function CacheTTL(seconds: number) {
  assertTtl(seconds, '@CacheTTL()');

  return SetMetadata(CACHE_TTL, seconds);
}
