import { SetMetadata } from '@bunavel/http';
import { NO_CACHE } from '../redis.constants';

/**
 * Keeps `CacheInterceptor` off a route (or a controller's routes) it would otherwise cover:
 * as a global interceptor, or on the controller.
 */
export function NoCache() {
  return SetMetadata(NO_CACHE, true);
}
