import { runOutsideCall } from '@bunavel/core/internal';
import type { CacheSetOptions } from '../interfaces/cache-set-options.interface';
import type {
  CacheStore,
  CacheTagKeys,
  TaggedCacheStore,
} from '../interfaces/cache-store.interface';
import type { CacheWrapOptions } from '../interfaces/cache-wrap-options.interface';
import type { Flight } from '../interfaces/flight.interface';
import { RESERVED_KEY_PREFIXES, TAG_MEMBERS_PREFIX, TAG_VERSION_PREFIX } from '../redis.constants';
import { assertTtl } from '../utils/assert-ttl';
import { checkTags } from '../utils/check-tags';
import { resolveSetOptions } from '../utils/resolve-set-options';
import { taggedStore } from '../utils/tagged-store';
import { withTimeout } from '../utils/with-timeout';

/** JSON cache over a CacheStore. Inject with `inject(Cache)`. */
export class Cache {
  private readonly inflight = new Map<string, Flight>();

  constructor(
    readonly store: CacheStore,
    private readonly defaultTtl = 0,
    private readonly prefix = '',
  ) {
    assertTtl(defaultTtl, 'Cache default TTL');
  }

  /**
   * The store key of `key`, coerced to a string as it always was. Keys starting with
   * '@tag:', '@tagv:' or '@tagk:' are where the stores keep tags.
   */
  private k(key: string): string {
    const name = String(key);

    if (RESERVED_KEY_PREFIXES.some((p) => name.startsWith(p)))
      throw new TypeError(
        `Cache: invalid key ${name}; keys starting with ${RESERVED_KEY_PREFIXES.join(', ')} are reserved for tags`,
      );

    return this.prefix + name;
  }

  private tagKeys(tags: readonly string[]): CacheTagKeys[] {
    return tags.map((tag) => ({
      members: this.prefix + TAG_MEMBERS_PREFIX + tag,
      version: this.prefix + TAG_VERSION_PREFIX + tag,
    }));
  }

  /**
   * A write or invalidation of the key: a wrap() in flight for it won't store its result,
   * and no new caller joins it (a call from now on starts a computation of its own).
   */
  private bump(key: string): void {
    const flight = this.inflight.get(key);

    if (flight === undefined) return;

    flight.stale = true;
    this.inflight.delete(key);
  }

  async get<T>(key: string): Promise<T | undefined> {
    const raw = await this.store.get(this.k(key));

    return raw === null ? undefined : (JSON.parse(raw) as T);
  }

  /**
   * Stores a value for `ttl` seconds (the second argument, or `{ ttl }`), recorded under
   * `tags` for invalidateTags(). `undefined` cannot be cached (JSON has no undefined); store
   * `null` instead.
   */
  async set<T>(key: string, value: T, ttlOrOptions?: number | CacheSetOptions): Promise<void> {
    if (value === undefined) throw new TypeError(`Cache.set(${key}): cannot cache undefined`);

    const where = `Cache.set(${key})`;
    const storeKey = this.k(key);
    const { ttl, tags } = resolveSetOptions(ttlOrOptions, this.defaultTtl, where);
    const store = tags.length > 0 ? taggedStore(this.store, where) : undefined;
    const json = JSON.stringify(value);

    this.bump(key);

    if (store) await store.setTagged(storeKey, json, ttl, this.tagKeys(tags));
    else await this.store.set(storeKey, json, ttl);
  }

  async del(key: string): Promise<boolean> {
    const storeKey = this.k(key);

    this.bump(key);

    return this.store.del(storeKey);
  }

  async has(key: string): Promise<boolean> {
    return this.store.has(this.k(key));
  }

  /**
   * Deletes every entry stored under any of the tags; resolves to how many were deleted.
   * A wrap() of a tagged key in flight meanwhile returns its value without storing it.
   * Throws when the store doesn't support tags.
   */
  async invalidateTags(tags: readonly string[]): Promise<number> {
    const list = checkTags(tags, 'Cache.invalidateTags');
    const store = taggedStore(this.store, 'Cache.invalidateTags');

    if (list.length === 0) return 0;

    for (const [key, flight] of this.inflight) {
      if (flight.tags.some((tag) => list.includes(tag))) this.bump(key);
    }

    return store.invalidateTags(this.tagKeys(list));
  }

  /**
   * Return the cached value, or compute it with `fn`, cache it, and return it.
   * Concurrent calls for the same key share one in-flight computation (per
   * process), so a cold key doesn't stampede the backing service. A set() or
   * del() of the key while `fn` runs wins: the computed value is returned but
   * not written over the newer value or the invalidation, and a call after it
   * computes afresh. So does an invalidateTags() of one of `tags`, from any
   * process sharing the store.
   */
  wrap<T>(
    key: string,
    ttlOrOptions: number | CacheWrapOptions,
    fn: () => T | Promise<T>,
  ): Promise<T> {
    const where = `Cache.wrap(${key})`;
    let storeKey: string;
    let ttl: number;
    let tags: string[];
    let store: TaggedCacheStore | undefined;

    try {
      storeKey = this.k(key);
      ({ ttl, tags } = resolveSetOptions(ttlOrOptions, this.defaultTtl, where));
      store = tags.length > 0 ? taggedStore(this.store, where) : undefined;
    } catch (error) {
      return Promise.reject(error);
    }

    const pending = this.inflight.get(key);

    if (pending) return pending.promise as Promise<T>;

    const timeout = typeof ttlOrOptions === 'object' ? (ttlOrOptions.timeout ?? 0) : 0;
    const limit = <R>(p: Promise<R>) => withTimeout(p, timeout);
    const flight: Flight = { promise: Promise.resolve(), tags, stale: false };

    // Shared by every caller: outside the first caller's call, so its abort fails none of them.
    flight.promise = runOutsideCall(async () => {
      const raw = await limit(this.store.get(storeKey));

      if (raw !== null) return JSON.parse(raw) as T;

      const tagKeys = store ? this.tagKeys(tags) : [];
      // Taken before fn runs: an invalidation from another process after this point means
      // fn may have read data older than it, so the store refuses the write.
      const since = store ? await limit(store.tagStamp(tagKeys)) : undefined;
      const value = await fn();

      if (value !== undefined && !flight.stale) {
        const json = JSON.stringify(value);

        if (store) await limit(store.setTagged(storeKey, json, ttl, tagKeys, since));
        else await limit(this.store.set(storeKey, json, ttl));
      }

      return value;
    }).finally(() => {
      if (this.inflight.get(key) === flight) this.inflight.delete(key);
    });

    this.inflight.set(key, flight);

    return flight.promise as Promise<T>;
  }

  onApplicationShutdown(): void {
    this.store.close?.();
  }
}
