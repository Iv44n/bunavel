import type { ModuleImport, Token } from '@bunavel/core';
import type { Duration } from '../locks.types';
import type { LockStore, LockStoreFactory } from './lock-store.interface';
import type { LocksLogger } from './locks-logger.interface';

export interface LocksModuleOptions {
  /**
   * Where leases live, shared by every instance: `postgresLockStore()`, `redisLockStore()`,
   * or your own LockStore. Default: an in-memory store, which only excludes callers within
   * one process, and is refused in production (NODE_ENV=production) unless
   * `allowInMemoryStorage` is set.
   */
  store?: LockStore | LockStoreFactory;
  /** Default lease length. Default `'30s'`. Leases renew every `ttl / 3`. */
  ttl?: Duration;
  /** Max wait for one store call (acquire, renew, release). Default `'10s'`. */
  storeTimeout?: Duration;
  /** Allow the in-memory store when NODE_ENV=production (one instance only). */
  allowInMemoryStorage?: boolean;
  /** Max wait on shutdown for lock-decorated calls still running. Default `'10s'`. */
  shutdownTimeout?: Duration;
  /**
   * On shutdown, an `@OnOneInstance` lease whose call started less than this long ago is
   * kept until then, so other instances skip the same tick instead of re-running it.
   * Default `'1s'`; 0 hands it back at once.
   */
  handoverGrace?: Duration;
  /** Where skips (debug), lost locks (warn) and hook failures (error) go. Default: console. */
  logger?: LocksLogger;
}

export interface LocksModuleAsyncOptions {
  /** Modules whose exports the factory needs (Nest's forRootAsync convention). */
  imports?: ModuleImport[];
  inject?: Token[];
  useFactory: (...deps: never[]) => LocksModuleOptions | Promise<LocksModuleOptions>;
}
