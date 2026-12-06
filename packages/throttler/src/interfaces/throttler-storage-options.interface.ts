export interface MemoryThrottlerStorageOptions {
  /**
   * Most keys (client × route × limit) kept at once. Default 100_000 (roughly 20 MB at
   * worst). Past it the oldest window is dropped, which resets that client's count, so size
   * it above the number of clients you expect within your longest ttl.
   */
  maxKeys?: number;
  /** Clock in ms, for tests. Default `Date.now`. */
  now?: () => number;
}

export interface RedisThrottlerStorageOptions {
  /** Prepended to every key. Default 'throttler:'. */
  prefix?: string;
  /**
   * Max ms to wait for Redis per request. Default 1000. While Redis is down, Bun's client
   * queues commands and reconnects with backoff (about 30 s before it gives up), so without
   * a bound every request would hang that long. Past it the request fails with a 500 (limits
   * fail closed). 0 or Infinity disables it.
   */
  timeout?: number;
}
