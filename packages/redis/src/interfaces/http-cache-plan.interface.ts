import type { CacheContextFn } from '../redis.types';
import type { CacheVaryOptions } from './cache-vary-options.interface';

/** How CacheInterceptor caches one route, from its decorators (a method's win over its controller's). */
export interface HttpCachePlan {
  off: boolean;
  ttl: number;
  key: string | CacheContextFn<string> | undefined;
  tags: readonly string[] | CacheContextFn<readonly string[]> | undefined;
  vary: { headers: readonly string[]; by: CacheVaryOptions['by'] };
  /** The vary headers as a set, for the response's own Vary. */
  varyHeaders: ReadonlySet<string>;
  /** `@CacheAuthorized()`, or a key per requester (`@CacheVary({ by })`). */
  personal: boolean;
}
