import type { CacheStore } from '../interfaces/cache-store.interface';
import type { MemoryStoreOptions } from '../interfaces/memory-store-options.interface';
import { assertTtl } from '../utils/assert-ttl';

/**
 * In-process store for tests and single-instance apps. Expired entries are
 * dropped on read and by a periodic sweep (the timer is unref'd, so it never
 * keeps the process alive); `maxEntries` caps memory by evicting the oldest.
 */
export class MemoryStore implements CacheStore {
  // Map keeps insertion order and set() re-inserts, so the first key is the oldest write.
  private readonly entries = new Map<string, { value: string; expiresAt: number }>();
  private readonly maxEntries: number;
  private timer: ReturnType<typeof setInterval> | undefined;

  constructor(options: MemoryStoreOptions = {}) {
    this.maxEntries = options.maxEntries ?? Infinity;

    if (!(this.maxEntries >= 1))
      throw new RangeError(`MemoryStore: maxEntries must be >= 1, got ${options.maxEntries}`);

    const every = options.sweepIntervalMs ?? 60_000;

    if (every > 0) {
      this.timer = setInterval(() => this.sweep(), every);
      this.timer.unref();
    }
  }

  get size(): number {
    return this.entries.size;
  }

  /** Remove every expired entry; returns how many were removed. */
  sweep(now = Date.now()): number {
    let removed = 0;

    for (const [key, e] of this.entries) {
      if (e.expiresAt !== 0 && e.expiresAt <= now) {
        this.entries.delete(key);
        removed++;
      }
    }

    return removed;
  }

  private live(key: string): string | null {
    const e = this.entries.get(key);

    if (!e) return null;

    if (e.expiresAt !== 0 && e.expiresAt <= Date.now()) {
      this.entries.delete(key);

      return null;
    }

    return e.value;
  }

  async get(key: string) {
    return this.live(key);
  }
  async set(key: string, value: string, ttlSeconds: number) {
    assertTtl(ttlSeconds, 'MemoryStore.set');
    this.entries.delete(key);
    this.entries.set(key, {
      value,
      expiresAt: ttlSeconds > 0 ? Date.now() + ttlSeconds * 1000 : 0,
    });

    // O(1): Map iteration order is insertion order, so the first key is the oldest write.
    // Expired entries are left to the periodic sweep instead of scanning here.
    if (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value;

      if (oldest !== undefined) this.entries.delete(oldest);
    }
  }
  async del(key: string) {
    const existed = this.live(key) !== null;

    this.entries.delete(key);

    return existed;
  }
  async has(key: string) {
    return this.live(key) !== null;
  }
  close() {
    if (this.timer) clearInterval(this.timer);

    this.timer = undefined;
  }
}
