import type { Token } from '@bunavel/core';

/** What `LockStore.acquire()` answers. Tokens are positive safe integers. */
export type LockAcquireResult = { acquired: true; fencingToken: number } | { acquired: false };

/**
 * Where leases live, shared by every instance (Nest's `LockStore`). `ttl` is in ms. Each
 * method must be atomic in the store:
 * - `acquire`: take `key` for `owner` if it is free or its lease has expired, and hand out a
 *   fencing token greater than any token issued for that key before.
 * - `renew`: push the expiry to `ttl` from now, only if `owner` still holds an unexpired lease.
 * - `release`: free `key`, only if `owner` still holds it. Never frees someone else's lease.
 *
 * Expiry should be measured on the store's clock (the database's, Redis's), not the caller's,
 * so instances with skewed clocks agree on when a lease ends. Run a store through
 * `lockStoreContract()` from `@bunavel/locks/testing` to check it.
 */
export interface LockStore {
  acquire(key: string, owner: string, ttl: number): Promise<LockAcquireResult>;
  renew(key: string, owner: string, ttl: number): Promise<boolean>;
  release(key: string, owner: string): Promise<boolean>;
  /** Optional one-time setup (a table, a script), run by LocksModule at boot. */
  init?(): Promise<void>;
}

/**
 * A store built when LocksModule starts, from providers of the app (a `Sql` or `Redis`
 * connection). `postgresLockStore()` and `redisLockStore()` return one. `resolve` returns
 * undefined for a token no module provides.
 */
export interface LockStoreFactory {
  /** For error messages: `'postgres'`, `'redis'`... */
  readonly kind: string;
  create(resolve: <T>(token: Token<T>) => T | undefined): LockStore;
}
