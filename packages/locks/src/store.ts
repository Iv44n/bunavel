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

export function isLockStoreFactory(value: unknown): value is LockStoreFactory {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { create?: unknown }).create === 'function' &&
    typeof (value as { acquire?: unknown }).acquire !== 'function'
  );
}

export function isLockStore(value: unknown): value is LockStore {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.acquire === 'function' &&
    typeof v.renew === 'function' &&
    typeof v.release === 'function'
  );
}

export interface MemoryLockStoreOptions {
  /** Clock in ms, for tests. Default `performance.now` offset to the epoch. */
  now?: () => number;
}

type Entry = { owner: string; expiresAt: number; token: number };

/**
 * Leases in this process's memory. It only excludes callers that share this object: two
 * app instances in one process (tests), or one app. It is not a distributed lock, so
 * LocksModule refuses it in production unless `allowInMemoryStorage` is set.
 */
export class MemoryLockStore implements LockStore {
  private readonly entries = new Map<string, Entry>();
  private readonly now: () => number;
  private token = 0;

  constructor(options: MemoryLockStoreOptions = {}) {
    const origin = Date.now() - performance.now();
    this.now = options.now ?? (() => origin + performance.now());
  }

  /** Keys currently held (unexpired). */
  get size(): number {
    const now = this.now();
    let n = 0;
    for (const e of this.entries.values()) if (e.expiresAt > now) n++;
    return n;
  }

  acquire(key: string, owner: string, ttl: number): Promise<LockAcquireResult> {
    const now = this.now();
    const entry = this.entries.get(key);
    if (entry && entry.expiresAt > now) return Promise.resolve({ acquired: false });
    if (this.entries.size >= 1024) this.prune(now);
    const token = ++this.token;
    this.entries.set(key, { owner, expiresAt: now + ttl, token });
    return Promise.resolve({ acquired: true, fencingToken: token });
  }

  renew(key: string, owner: string, ttl: number): Promise<boolean> {
    const now = this.now();
    const entry = this.entries.get(key);
    if (!entry || entry.owner !== owner || entry.expiresAt <= now) return Promise.resolve(false);
    entry.expiresAt = now + ttl;
    return Promise.resolve(true);
  }

  release(key: string, owner: string): Promise<boolean> {
    const entry = this.entries.get(key);
    if (!entry || entry.owner !== owner || entry.expiresAt <= this.now())
      return Promise.resolve(false);
    this.entries.delete(key);
    return Promise.resolve(true);
  }

  private prune(now: number): void {
    for (const [key, e] of this.entries) if (e.expiresAt <= now) this.entries.delete(key);
  }
}

/** An in-process store (see MemoryLockStore). Share one object between apps to test them together. */
export function memoryLockStore(options: MemoryLockStoreOptions = {}): MemoryLockStore {
  return new MemoryLockStore(options);
}
