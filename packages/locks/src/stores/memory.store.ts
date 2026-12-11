import type { LockAcquireResult, LockStore } from '../interfaces/lock-store.interface';
import type { MemoryLockStoreOptions } from '../interfaces/memory-lock-store-options.interface';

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
