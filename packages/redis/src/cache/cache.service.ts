import { runOutsideCall } from '@bunavel/core/internal';
import type { CacheStore } from '../interfaces/cache-store.interface';
import { assertTtl } from '../utils/assert-ttl';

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
    // Shared by every caller: outside the first caller's call, so its abort fails none of them.
    const run = runOutsideCall(async () => {
      const hit = await this.get<T>(key);

      if (hit !== undefined) return hit;

      const value = await fn();

      if (value !== undefined && this.generations.get(key) === 0) {
        await this.store.set(this.k(key), JSON.stringify(value), ttlSeconds);
      }

      return value;
    }).finally(() => {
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
