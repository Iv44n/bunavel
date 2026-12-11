import type { MemoryThrottlerStorageOptions } from '../interfaces/throttler-storage-options.interface';
import type { ThrottlerRecord } from '../interfaces/throttler-record.interface';
import type { ThrottlerStorage } from './throttler.storage';

type Window = { key: string; hits: number; start: number; expiresAt: number };

/** One window length: a lookup by key, plus a FIFO of windows in start (= expiry) order. */
type Bucket = { windows: Map<string, Window>; fifo: Window[]; head: number };

/**
 * In-process counts: synchronous, no timers. Each window length (`ttl`) has its own FIFO in
 * start order, which is also expiry order, so expired windows are dropped from the front as
 * new ones start: amortized O(1) per new window (times the number of distinct ttls), since
 * each window is enqueued and dequeued once. Memory is bounded by `maxKeys`: at capacity,
 * expired windows go first, then the live window that started earliest; the window being
 * counted is never the one dropped. A window is identified by key and ttl. Each process
 * counts on its own: for several instances use RedisThrottlerStorage.
 */
export class MemoryThrottlerStorage implements ThrottlerStorage {
  private readonly buckets = new Map<number, Bucket>();
  private count = 0;
  private readonly maxKeys: number;
  private readonly now: () => number;

  constructor(options: MemoryThrottlerStorageOptions = {}) {
    this.maxKeys = options.maxKeys ?? 100_000;

    if (!Number.isInteger(this.maxKeys) || this.maxKeys < 1) {
      throw new RangeError(
        `MemoryThrottlerStorage: maxKeys must be an integer >= 1, got ${options.maxKeys}`,
      );
    }

    this.now = options.now ?? Date.now;
  }

  /** Windows currently held (including expired ones not yet dropped). */
  get size(): number {
    return this.count;
  }

  increment(key: string, ttl: number): ThrottlerRecord {
    const now = this.now();
    let bucket = this.buckets.get(ttl);

    if (bucket === undefined) {
      this.buckets.set(ttl, (bucket = { windows: new Map(), fifo: [], head: 0 }));
    }

    let w = bucket.windows.get(key);

    if (w === undefined || w.expiresAt <= now) {
      // The replaced window (if any) stays in the FIFO but no longer matches the lookup, so
      // it is skipped when it reaches the front.
      if (w === undefined) this.count++;

      w = { key, hits: 0, start: now, expiresAt: now + ttl };
      bucket.windows.set(key, w);
      bucket.fifo.push(w);
      this.prune(now, w);
    }

    w.hits++;

    return { totalHits: w.hits, timeToExpire: w.expiresAt - now };
  }

  /** The bucket's first window still in the lookup, dropping stale entries before it. */
  private front(bucket: Bucket): Window | undefined {
    const { fifo, windows } = bucket;

    while (bucket.head < fifo.length) {
      const w = fifo[bucket.head]!;

      if (windows.get(w.key) === w) return w;

      bucket.head++;
    }

    return undefined;
  }

  private dequeue(bucket: Bucket, w: Window): void {
    bucket.windows.delete(w.key);
    bucket.head++;
    this.count--;
  }

  private prune(now: number, current: Window): void {
    for (const [ttl, bucket] of this.buckets) {
      for (
        let w = this.front(bucket);
        w !== undefined && w.expiresAt <= now;
        w = this.front(bucket)
      ) {
        this.dequeue(bucket, w);
      }

      this.compact(ttl, bucket);
    }

    // Still over: every window left is live. Drop the one that started earliest, never the
    // window being counted (it is the newest, at the back of its FIFO).
    while (this.count > this.maxKeys) {
      let victim: { bucket: Bucket; w: Window } | undefined;

      for (const bucket of this.buckets.values()) {
        const w = this.front(bucket);

        if (
          w !== undefined &&
          w !== current &&
          (victim === undefined || w.start < victim.w.start)
        ) {
          victim = { bucket, w };
        }
      }

      if (victim === undefined) break;

      this.dequeue(victim.bucket, victim.w);
    }

    for (const [ttl, bucket] of this.buckets) this.compact(ttl, bucket);
  }

  /** Reclaim the FIFO's consumed front once it is half the array; drop empty buckets. */
  private compact(ttl: number, bucket: Bucket): void {
    if (bucket.windows.size === 0) {
      this.buckets.delete(ttl);
    } else if (bucket.head > 1024 && bucket.head * 2 > bucket.fifo.length) {
      bucket.fifo = bucket.fifo.slice(bucket.head);
      bucket.head = 0;
    }
  }
}
