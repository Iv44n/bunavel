import type { RedisClient } from 'bun';

export interface RedisLockStoreOptions {
  /**
   * Prepended to every key: locks are `<prefix>lock:<key>`, the fencing counter is
   * `<prefix>fencing-token`. Default `'bunavel:locks:'`.
   */
  prefix?: string;
}

export interface RedisLockStoreFactoryOptions extends RedisLockStoreOptions {
  /** A Bun Redis client to use. Default: RedisModule's connection, else Bun's default `redis`. */
  client?: RedisClient;
  /** A named RedisModule connection (`RedisModule.forRoot({ name })`). */
  connection?: string;
}
