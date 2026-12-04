import { Module, type DynamicModule } from '../di/module';
import type { Token } from '../di/tokens';
import { RedisModule, type Redis } from './redis.module';

/** Raw string storage behind `Cache`. TTL is in seconds; 0 means no expiry. */
export interface CacheStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ttlSeconds: number): Promise<void>;
  del(key: string): Promise<boolean>;
  has(key: string): Promise<boolean>;
}

/** In-process store with lazy TTL expiry. For tests and single-instance apps. */
export class MemoryStore implements CacheStore {
  private readonly entries = new Map<string, { value: string; expiresAt: number }>();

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
    this.entries.set(key, { value, expiresAt: ttlSeconds > 0 ? Date.now() + ttlSeconds * 1000 : 0 });
  }
  async del(key: string) {
    const existed = this.live(key) !== null;
    this.entries.delete(key);
    return existed;
  }
  async has(key: string) {
    return this.live(key) !== null;
  }
}

export class RedisStore implements CacheStore {
  constructor(private readonly client: Redis) {}

  get(key: string) {
    return this.client.get(key);
  }
  async set(key: string, value: string, ttlSeconds: number) {
    if (ttlSeconds > 0) await this.client.set(key, value, 'EX', ttlSeconds);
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
  /** Default TTL in seconds; 0 = no expiry. Default 0. */
  ttl?: number;
  /** Prepended to every key, e.g. 'app:'. */
  prefix?: string;
}

/** JSON cache over a CacheStore. Inject with `inject(Cache)`. */
export class Cache {
  private readonly inflight = new Map<string, Promise<unknown>>();

  constructor(
    readonly store: CacheStore,
    private readonly defaultTtl = 0,
    private readonly prefix = '',
  ) {}

  private k(key: string): string {
    return this.prefix + key;
  }

  async get<T>(key: string): Promise<T | undefined> {
    const raw = await this.store.get(this.k(key));
    return raw === null ? undefined : (JSON.parse(raw) as T);
  }

  /** `undefined` cannot be cached (JSON has no undefined); store `null` instead. */
  async set<T>(key: string, value: T, ttlSeconds = this.defaultTtl): Promise<void> {
    if (value === undefined) throw new TypeError(`Cache.set(${key}): cannot cache undefined`);
    await this.store.set(this.k(key), JSON.stringify(value), ttlSeconds);
  }

  del(key: string): Promise<boolean> {
    return this.store.del(this.k(key));
  }

  has(key: string): Promise<boolean> {
    return this.store.has(this.k(key));
  }

  /**
   * Return the cached value, or compute it with `fn`, cache it, and return it.
   * Concurrent calls for the same key share one in-flight computation
   * (per process), so a cold key doesn't stampede the backing service.
   */
  wrap<T>(key: string, ttlSeconds: number, fn: () => T | Promise<T>): Promise<T> {
    const pending = this.inflight.get(key);
    if (pending) return pending as Promise<T>;
    const run = (async () => {
      const hit = await this.get<T>(key);
      if (hit !== undefined) return hit;
      const value = await fn();
      if (value !== undefined) await this.set(key, value, ttlSeconds);
      return value;
    })().finally(() => this.inflight.delete(key));
    this.inflight.set(key, run);
    return run;
  }
}

@Module({})
export class CacheModule {
  static forRoot(options: CacheOptions = {}): DynamicModule {
    const { store = 'memory', ttl = 0, prefix = '' } = options;
    const provider =
      store === 'redis'
        ? {
            provide: Cache,
            inject: [RedisModule.token(options.redis)] as Token[],
            useFactory: (client: Redis) => new Cache(new RedisStore(client), ttl, prefix),
          }
        : { provide: Cache, useFactory: () => new Cache(new MemoryStore(), ttl, prefix) };
    return { module: CacheModule, global: true, providers: [provider], exports: [Cache] };
  }
}
