import type { CacheTagKeys, TaggedCacheStore } from '../interfaces/cache-store.interface';
import type { MemoryStoreOptions } from '../interfaces/memory-store-options.interface';
import { assertTtl } from '../utils/assert-ttl';
import { MemoryTags } from './memory-tags';

/**
 * In-process store for tests and single-instance apps. Expired entries are
 * dropped on read and by a periodic sweep (the timer is unref'd, so it never
 * keeps the process alive); `maxEntries` caps memory by evicting the oldest.
 * Supports tags (see MemoryTags).
 */
export class MemoryStore implements TaggedCacheStore {
  // Map keeps insertion order and set() re-inserts, so the first key is the oldest write.
  private readonly entries = new Map<string, { value: string; expiresAt: number }>();
  private readonly tags = new MemoryTags();
  /** The cap on entries; Infinity when unbounded. */
  readonly maxEntries: number;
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
        this.remove(key);
        removed++;
      }
    }

    this.tags.sweep(now);

    return removed;
  }

  private remove(key: string): void {
    this.entries.delete(key);
    this.tags.unlink(key);
  }

  private live(key: string): string | null {
    const e = this.entries.get(key);

    if (!e) return null;

    if (e.expiresAt !== 0 && e.expiresAt <= Date.now()) {
      this.remove(key);

      return null;
    }

    return e.value;
  }

  /** Writes the entry; a key written again leaves the tags it had. */
  private write(key: string, value: string, ttlSeconds: number, where: string): void {
    assertTtl(ttlSeconds, where);
    this.remove(key);
    this.entries.set(key, {
      value,
      expiresAt: ttlSeconds > 0 ? Date.now() + ttlSeconds * 1000 : 0,
    });

    // O(1): Map iteration order is insertion order, so the first key is the oldest write.
    // Expired entries are left to the periodic sweep instead of scanning here.
    if (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value;

      if (oldest !== undefined) this.remove(oldest);
    }
  }

  async get(key: string) {
    return this.live(key);
  }
  async set(key: string, value: string, ttlSeconds: number) {
    this.write(key, value, ttlSeconds, 'MemoryStore.set');
  }
  async del(key: string) {
    const existed = this.live(key) !== null;

    this.remove(key);

    return existed;
  }
  async has(key: string) {
    return this.live(key) !== null;
  }
  async setTagged(
    key: string,
    value: string,
    ttlSeconds: number,
    tags: readonly CacheTagKeys[],
    since?: string,
  ) {
    if (since !== undefined && since !== this.tags.stamp(tags)) return false;

    // Synchronous from the check to the last tag linked: no invalidation runs in between.
    this.write(key, value, ttlSeconds, 'MemoryStore.setTagged');

    // Evicted at once (maxEntries): nothing to tag.
    if (this.entries.has(key)) this.tags.link(key, tags);

    return true;
  }
  async tagStamp(tags: readonly CacheTagKeys[]) {
    return this.tags.stamp(tags);
  }
  async invalidateTags(tags: readonly CacheTagKeys[]) {
    let deleted = 0;

    for (const key of this.tags.invalidate(tags)) {
      if (this.live(key) !== null) deleted++;

      this.remove(key);
    }

    return deleted;
  }
  close() {
    if (this.timer) clearInterval(this.timer);

    this.timer = undefined;
  }
}
