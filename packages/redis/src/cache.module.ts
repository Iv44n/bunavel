import { Module, type DynamicModule } from '@bunavel/core';
import type { Token } from '@bunavel/core';
import { RedisModule, type Redis } from './redis.module';

/** Raw string storage behind `Cache`. TTL is in seconds (fractions allowed); 0 means no expiry. */
export interface CacheStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ttlSeconds: number): Promise<void>;
  del(key: string): Promise<boolean>;
  has(key: string): Promise<boolean>;
  /** Release timers owned by the store. */
  close?(): void;
}

/** Throws unless `ttl` is a finite number >= 0 (0 = no expiry). */
export function assertTtl(ttl: number, where: string): void {
  if (!Number.isFinite(ttl) || ttl < 0) {
    throw new RangeError(
      `${where}: TTL must be a finite number of seconds >= 0 (0 = no expiry), got ${ttl}`,
    );
  }
}

export interface MemoryStoreOptions {
  /** Evict the oldest writes beyond this many entries. Default unbounded. */
  maxEntries?: number;
  /** How often expired entries are swept, in ms. Default 60_000; 0 disables the sweep. */
  sweepIntervalMs?: number;
}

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

export class RedisStore implements CacheStore {
  constructor(private readonly client: Redis) {}

  get(key: string) {
    return this.client.get(key);
  }
  async set(key: string, value: string, ttlSeconds: number) {
    assertTtl(ttlSeconds, 'RedisStore.set');
    // PX (milliseconds) so fractional TTLs work; EX only accepts whole seconds.
    if (ttlSeconds > 0)
      await this.client.set(key, value, 'PX', Math.max(1, Math.ceil(ttlSeconds * 1000)));
    else await this.client.set(key, value);
  }
  async del(key: string) {
    return (await this.client.del(key)) > 0;
  }
  has(key: string) {
    return this.client.exists(key);
  }
}

export interface CacheOptions {
  /** Default 'memory'. 'redis' requires RedisModule.forRoot() to be imported. */
  store?: 'memory' | 'redis';
  /** Named Redis connection (RedisModule.forRoot({ name })). */
  redis?: string;
  /** Default TTL in seconds (fractions allowed); 0 = no expiry. Default 0. */
  ttl?: number;
  /** Prepended to every key, e.g. 'app:'. */
  prefix?: string;
  /** Memory store only: cap on entries, oldest evicted first. */
  maxEntries?: number;
  /** Memory store only: expired-entry sweep interval in ms. Default 60_000. */
  sweepIntervalMs?: number;
}

/** JSON cache over a CacheStore. Inject with `inject(Cache)`. */
export class Cache {
  private readonly inflight = new Map<string, Promise<unknown>>();
  // Tracked only while a wrap() is in flight for the key: set()/del() bump it,
  // and the wrap skips writing its now-stale result if it changed.
  private readonly generations = new Map<string, number>();

  constructor(
    readonly store: CacheStore,
    private readonly defaultTtl = 0,
    private readonly prefix = '',
  ) {
    assertTtl(defaultTtl, 'Cache default TTL');
  }

  private k(key: string): string {
    return this.prefix + key;
  }

  private bump(key: string): void {
    const gen = this.generations.get(key);
    if (gen !== undefined) this.generations.set(key, gen + 1);
  }

  async get<T>(key: string): Promise<T | undefined> {
    const raw = await this.store.get(this.k(key));
    return raw === null ? undefined : (JSON.parse(raw) as T);
  }

  /** `undefined` cannot be cached (JSON has no undefined); store `null` instead. */
  async set<T>(key: string, value: T, ttlSeconds = this.defaultTtl): Promise<void> {
    if (value === undefined) throw new TypeError(`Cache.set(${key}): cannot cache undefined`);
    assertTtl(ttlSeconds, `Cache.set(${key})`);
    this.bump(key);
    await this.store.set(this.k(key), JSON.stringify(value), ttlSeconds);
  }

  del(key: string): Promise<boolean> {
    this.bump(key);
    return this.store.del(this.k(key));
  }

  has(key: string): Promise<boolean> {
    return this.store.has(this.k(key));
  }

  /**
   * Return the cached value, or compute it with `fn`, cache it, and return it.
   * Concurrent calls for the same key share one in-flight computation (per
   * process), so a cold key doesn't stampede the backing service. A set() or
   * del() of the key while `fn` runs wins: the computed value is returned but
   * not written over the newer value or the invalidation.
   */
  wrap<T>(key: string, ttlSeconds: number, fn: () => T | Promise<T>): Promise<T> {
    try {
      assertTtl(ttlSeconds, `Cache.wrap(${key})`);
    } catch (error) {
      return Promise.reject(error);
    }
    const pending = this.inflight.get(key);
    if (pending) return pending as Promise<T>;
    this.generations.set(key, 0);
    const run = (async () => {
      const hit = await this.get<T>(key);
      if (hit !== undefined) return hit;
      const value = await fn();
      if (value !== undefined && this.generations.get(key) === 0) {
        await this.store.set(this.k(key), JSON.stringify(value), ttlSeconds);
      }
      return value;
    })().finally(() => {
      this.inflight.delete(key);
      this.generations.delete(key);
    });
    this.inflight.set(key, run);
    return run;
  }

  onApplicationShutdown(): void {
    this.store.close?.();
  }
}

@Module({})
export class CacheModule {
  static forRoot(options: CacheOptions = {}): DynamicModule {
    const { store = 'memory', ttl = 0, prefix = '' } = options;
    assertTtl(ttl, 'CacheModule.forRoot');
    const provider =
      store === 'redis'
        ? {
            provide: Cache,
            inject: [RedisModule.token(options.redis)] as Token[],
            useFactory: (client: Redis) => new Cache(new RedisStore(client), ttl, prefix),
          }
        : {
            provide: Cache,
            useFactory: () =>
              new Cache(
                new MemoryStore({
                  maxEntries: options.maxEntries,
                  sweepIntervalMs: options.sweepIntervalMs,
                }),
                ttl,
                prefix,
              ),
          };
    return { module: CacheModule, global: true, providers: [provider], exports: [Cache] };
  }
}
