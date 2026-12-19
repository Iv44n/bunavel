import type { CacheSetOptions } from './cache-set-options.interface';

/** Options of `Cache.wrap()`. */
export interface CacheWrapOptions extends CacheSetOptions {
  /**
   * Fail the wrap() when a store operation (the read, the tag stamp, the write) takes longer
   * than this many ms; `fn` itself isn't limited. For callers that would rather go without
   * the cache than wait on a stalled store. Default: no limit.
   */
  timeout?: number;
}
