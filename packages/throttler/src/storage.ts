import type { RedisClient } from 'bun';

/** A key's hit count in its current window, and the ms until that window ends. */
export interface ThrottlerRecord {
  totalHits: number;
  timeToExpire: number;
}

/**
 * Where hit counts live (Nest's ThrottlerStorage). A fixed window per key: the first hit
 * starts a window of `ttl` ms, later hits count against it until it ends. Return a plain
 * record when you can answer synchronously: routes then stay promise-free.
 */
export interface ThrottlerStorage {
  increment(key: string, ttl: number): ThrottlerRecord | Promise<ThrottlerRecord>;
}
/** Injection token for the store: `inject(ThrottlerStorage)`. */
export abstract class ThrottlerStorage {}

export interface MemoryThrottlerStorageOptions {
  /**
   * Most keys (client × route × limit) kept at once. Default 100_000 (roughly 20 MB at
   * worst). Past it the oldest window is dropped, which resets that client's count, so size
   * it above the number of clients you expect within your longest ttl.
   */
  maxKeys?: number;
  /** Clock in ms, for tests. Default `Date.now`. */
  now?: () => number;
}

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

// INCR and the expiry run atomically: two instances can't both start a window, and a key
// can't be left without a TTL (a crash between INCR and PEXPIRE would make it permanent).
const SCRIPT = `local hits = redis.call('INCR', KEYS[1])
local ttl = redis.call('PTTL', KEYS[1])
if ttl < 0 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) ttl = tonumber(ARGV[1]) end
return {hits, ttl}`;
const SHA = new Bun.CryptoHasher('sha1').update(SCRIPT).digest('hex');

export interface RedisThrottlerStorageOptions {
  /** Prepended to every key. Default 'throttler:'. */
  prefix?: string;
  /**
   * Max ms to wait for Redis per request. Default 1000. While Redis is down, Bun's client
   * queues commands and reconnects with backoff (about 30 s before it gives up), so without
   * a bound every request would hang that long. Past it the request fails with a 500 (limits
   * fail closed). 0 or Infinity disables it.
   */
  timeout?: number;
}

/**
 * Counts shared by every instance, on Bun's native Redis client (`Bun.redis`, or the
 * client RedisModule provides). One round trip per limit: a Lua script does INCR and
 * PEXPIRE atomically, sent with EVALSHA (EVAL once if Redis hasn't cached the script).
 */
export class RedisThrottlerStorage implements ThrottlerStorage {
  private readonly prefix: string;
  private readonly timeout: number;

  constructor(
    private readonly client: RedisClient,
    options: RedisThrottlerStorageOptions = {},
  ) {
    this.prefix = options.prefix ?? 'throttler:';
    this.timeout = options.timeout ?? 1000;
    if (typeof this.timeout !== 'number' || Number.isNaN(this.timeout) || this.timeout < 0) {
      throw new RangeError(
        `RedisThrottlerStorage: timeout must be a number of ms >= 0, got ${String(options.timeout)}`,
      );
    }
  }

  increment(key: string, ttl: number): Promise<ThrottlerRecord> {
    const ms = this.timeout;
    // 0 disables; so does anything setTimeout can't hold (it would fire at once).
    if (!(ms > 0 && ms <= 2 ** 31 - 1)) return this.run(key, ttl);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`RedisThrottlerStorage: no reply from Redis within ${ms}ms`)),
        ms,
      );
    });
    return Promise.race([this.run(key, ttl), timedOut]).finally(() => clearTimeout(timer));
  }

  private async run(key: string, ttl: number): Promise<ThrottlerRecord> {
    const args = ['1', this.prefix + key, String(Math.max(1, Math.ceil(ttl)))];
    let reply: unknown;
    try {
      reply = await this.client.send('EVALSHA', [SHA, ...args]);
    } catch (error) {
      if (!String((error as Error)?.message).startsWith('NOSCRIPT')) throw error;
      reply = await this.client.send('EVAL', [SCRIPT, ...args]);
    }
    if (!Array.isArray(reply) || typeof reply[0] !== 'number' || typeof reply[1] !== 'number') {
      throw new Error(`RedisThrottlerStorage: unexpected reply ${JSON.stringify(reply)}`);
    }
    return { totalHits: reply[0], timeToExpire: reply[1] };
  }
}
