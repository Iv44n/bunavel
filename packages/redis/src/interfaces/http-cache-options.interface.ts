/** Options of `CacheInterceptor`, under `CacheModule.forRoot({ http })`. */
export interface HttpCacheOptions {
  /** Header set to `HIT` or `MISS` on cached routes; `false` sends none. Default 'X-Cache'. */
  header?: string | false;
  /**
   * Response headers stored and replayed besides the defaults (content-type, etag,
   * cache-control and the others that describe the content).
   */
  headers?: readonly string[];
  /**
   * Seconds a route's response is kept when the route has no `@CacheTTL()`. Default 60. The
   * module's `ttl` doesn't apply: request URLs (and so keys) are the client's to choose.
   */
  ttl?: number;
  /**
   * How long a request waits on the store (a read, a write) before it is served without the
   * cache, in ms. Default 150; 0 waits as long as the store takes.
   */
  timeout?: number;
  /** Largest body stored, in bytes; a larger response is sent but not cached. Default 1 MiB. */
  maxBodySize?: number;
}
