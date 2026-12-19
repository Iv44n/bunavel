import type { CacheStore } from './cache-store.interface';
import type { HttpCacheOptions } from './http-cache-options.interface';

export interface CacheOptions {
  /**
   * Default 'memory'. 'redis' requires RedisModule.forRoot() to be imported. A `CacheStore`
   * of your own is used as it is.
   */
  store?: 'memory' | 'redis' | CacheStore;
  /** Named Redis connection (RedisModule.forRoot({ name })). */
  redis?: string;
  /** Default TTL in seconds (fractions allowed); 0 = no expiry. Default 0. */
  ttl?: number;
  /** Prepended to every key, e.g. 'app:'. */
  prefix?: string;
  /** Memory store only: cap on entries, oldest evicted first. */
  maxEntries?: number;
  /** Memory store only: expired-entry sweep interval in ms. Default 60_000. */
  sweepIntervalMs?: number;
  /** Options of `CacheInterceptor`, the route response cache. */
  http?: HttpCacheOptions;
}
