/** Raw string storage behind `Cache`. TTL is in seconds (fractions allowed); 0 means no expiry. */
export interface CacheStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ttlSeconds: number): Promise<void>;
  del(key: string): Promise<boolean>;
  has(key: string): Promise<boolean>;
  /** Release timers owned by the store. */
  close?(): void;
}

/** The store keys of one tag, as `Cache` names them (prefix included). */
export interface CacheTagKeys {
  /** Where the keys recorded under the tag are kept (a set, on Redis). */
  members: string;
  /** Where the tag's invalidation count is kept, for `tagStamp()`. */
  version: string;
}

/**
 * A `CacheStore` that also supports tags: `Cache.set(key, value, { tags })` and
 * `Cache.invalidateTags()` need one.
 */
export interface TaggedCacheStore extends CacheStore {
  /**
   * Stores the value and records its key under every tag, atomically with respect to
   * `invalidateTags()`. With `since` (from `tagStamp()`), writes nothing and resolves `false`
   * when one of the tags was invalidated after the stamp was taken.
   */
  setTagged(
    key: string,
    value: string,
    ttlSeconds: number,
    tags: readonly CacheTagKeys[],
    since?: string,
  ): Promise<boolean>;
  /** An opaque stamp of the tags' invalidations so far, for `setTagged(..., since)`. */
  tagStamp(tags: readonly CacheTagKeys[]): Promise<string>;
  /** Deletes every key recorded under the tags; resolves to how many keys were deleted. */
  invalidateTags(tags: readonly CacheTagKeys[]): Promise<number>;
}
