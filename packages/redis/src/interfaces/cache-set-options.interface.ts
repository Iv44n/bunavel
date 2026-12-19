/** Options of `Cache.set()` and `Cache.wrap()`. */
export interface CacheSetOptions {
  /** Seconds (fractions allowed); 0 = no expiry. Default: the cache's default TTL. */
  ttl?: number;
  /** Tags the entry is recorded under, for `invalidateTags()`. Needs a store with tag support. */
  tags?: readonly string[];
}
