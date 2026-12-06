import type { RedisOptions as BunRedisOptions } from 'bun';

export type RedisOptions = BunRedisOptions & {
  /** Defaults to REDIS_URL / VALKEY_URL / redis://localhost:6379 (Bun's defaults). */
  url?: string;
  /** Name a second connection; inject it with `inject(RedisModule.token('name'))`. */
  name?: string;
  /** Run PING at boot so a bad URL fails startup, not the first request. Default true. */
  verifyConnection?: boolean;
  /**
   * Max ms for the boot-time connection check and for `check()` (health). Default 5000;
   * 0 or Infinity disables it. Without a limit, Bun's reconnect backoff (20 retries) makes
   * both take ~30s to fail. Note it also bounds how long boot waits for Redis to come up.
   */
  healthTimeout?: number;
};
