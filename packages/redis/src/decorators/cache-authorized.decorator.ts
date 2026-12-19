import { SetMetadata } from '@bunavel/http';
import { CACHE_AUTHORIZED } from '../redis.constants';

/**
 * Lets `CacheInterceptor` cache requests that may be someone's own, which it otherwise
 * passes through: those with an Authorization or Cookie header, or a `ctx.user`. Use it on
 * routes whose answer is the same for everyone; one that depends on who asks needs a key
 * per requester instead, which opts in as well:
 *
 *   @CacheVary({ by: (ctx) => ctx.user?.id })
 */
export function CacheAuthorized() {
  return SetMetadata(CACHE_AUTHORIZED, true);
}
