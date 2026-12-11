import { describe, expect, test } from 'bun:test';
import { Bunavel, Module, inject } from 'bunavel';
import { Cache, CacheModule, MemoryStore, Redis, RedisModule } from 'bunavel/redis';

describe('Cache (memory store)', () => {
  test('get/set/has/del round-trip JSON values', async () => {
    const cache = new Cache(new MemoryStore(), 0, 'app:');

    expect(await cache.get('missing')).toBeUndefined();
    await cache.set('user', { id: 1, tags: ['a'] });
    expect(await cache.get<{ id: number; tags: string[] }>('user')).toEqual({ id: 1, tags: ['a'] });
    expect(await cache.has('user')).toBe(true);
    expect(await cache.del('user')).toBe(true);
    expect(await cache.del('user')).toBe(false);
    expect(await cache.has('user')).toBe(false);
  });

  test('null is cacheable, undefined is rejected', async () => {
    const cache = new Cache(new MemoryStore());

    await cache.set('n', null);
    expect(await cache.has('n')).toBe(true);
    expect(await cache.get('n')).toBeNull();
    await expect(cache.set('u', undefined)).rejects.toThrow(/cannot cache undefined/);
  });

  test('entries expire after their TTL', async () => {
    const cache = new Cache(new MemoryStore());

    await cache.set('short', 'v', 0.05);
    expect(await cache.get('short')).toBe('v');
    await Bun.sleep(80);
    expect(await cache.get('short')).toBeUndefined();
    expect(await cache.has('short')).toBe(false);
  });

  test('default TTL from options applies when none is passed', async () => {
    const cache = new Cache(new MemoryStore(), 0.05);

    await cache.set('k', 1);
    await Bun.sleep(80);
    expect(await cache.get('k')).toBeUndefined();
  });

  test('wrap with an invalid TTL rejects instead of throwing synchronously', async () => {
    const cache = new Cache(new MemoryStore());
    const result = cache.wrap('k', -1, () => 1);

    expect(result).toBeInstanceOf(Promise);
    await expect(result).rejects.toThrow();
  });

  test('wrap computes once and shares the in-flight promise', async () => {
    const cache = new Cache(new MemoryStore());
    let calls = 0;

    const compute = async () => {
      calls++;
      await Bun.sleep(20);

      return { n: 42 };
    };

    const results = await Promise.all(
      Array.from({ length: 10 }, () => cache.wrap('hot', 60, compute)),
    );

    expect(calls).toBe(1);
    expect(results.every((r) => r.n === 42)).toBe(true);
    // Subsequent calls hit the cache.
    expect(await cache.wrap('hot', 60, compute)).toEqual({ n: 42 });
    expect(calls).toBe(1);
  });

  test('wrap does not cache failures and clears the in-flight slot', async () => {
    const cache = new Cache(new MemoryStore());
    let calls = 0;

    const flaky = async () => {
      calls++;

      if (calls === 1) throw new Error('boom');

      return 'ok';
    };

    await expect(cache.wrap('k', 60, flaky)).rejects.toThrow('boom');
    expect(await cache.wrap('k', 60, flaky)).toBe('ok');
    expect(calls).toBe(2);
  });

  test('CacheModule.forRoot() provides an injectable memory Cache', async () => {
    class Svc {
      cache = inject(Cache);
    }
    @Module({ imports: [CacheModule.forRoot({ prefix: 't:' })], providers: [Svc] })
    class M {}
    const app = await Bunavel.create(M);
    const svc = app.get(Svc);

    await svc.cache.set('a', 1);
    expect(await svc.cache.get('a')).toBe(1);
    expect(svc.cache.store).toBeInstanceOf(MemoryStore);
    await app.close();
  });

  test('expired entries are swept even if never read again', async () => {
    const store = new MemoryStore({ sweepIntervalMs: 0 });

    for (let i = 0; i < 1000; i++) await store.set(`k${i}`, 'v', 0.01);

    await store.set('keep', 'v', 0);
    expect(store.size).toBe(1001);
    await Bun.sleep(20);
    expect(store.sweep()).toBe(1000);
    expect(store.size).toBe(1);
  });

  test('the periodic sweep runs on its own and stops on close', async () => {
    const store = new MemoryStore({ sweepIntervalMs: 10 });

    await store.set('a', 'v', 0.005);
    await Bun.sleep(40);
    expect(store.size).toBe(0);
    store.close();
  });

  test('maxEntries evicts the oldest writes first', async () => {
    const store = new MemoryStore({ maxEntries: 2, sweepIntervalMs: 0 });

    await store.set('a', '1', 0);
    await store.set('b', '2', 0);
    await store.set('a', '1b', 0); // re-write makes 'a' the newest
    await store.set('c', '3', 0);
    expect(await store.get('b')).toBeNull();
    expect(await store.get('a')).toBe('1b');
    expect(await store.get('c')).toBe('3');
    expect(() => new MemoryStore({ maxEntries: 0 })).toThrow(/maxEntries/);
  });

  test('negative or non-finite TTLs are rejected; fractional TTLs work', async () => {
    const cache = new Cache(new MemoryStore({ sweepIntervalMs: 0 }));

    await expect(cache.set('k', 1, -1)).rejects.toThrow(/TTL must be a finite number/);
    await expect(cache.set('k', 1, Number.NaN)).rejects.toThrow(/TTL/);
    await expect(cache.wrap('k', -5, () => 1)).rejects.toThrow(/TTL/);
    expect(() => new Cache(new MemoryStore(), -1)).toThrow(/TTL/);
    expect(() => CacheModule.forRoot({ ttl: Infinity })).toThrow(/TTL/);
    await cache.set('half', 'v', 0.03);
    expect(await cache.get('half')).toBe('v');
    await Bun.sleep(50);
    expect(await cache.get('half')).toBeUndefined();
  });

  test('a set() during an in-flight wrap() is not overwritten by the stale result', async () => {
    const cache = new Cache(new MemoryStore({ sweepIntervalMs: 0 }));
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const wrapped = cache.wrap('k', 60, async () => {
      await gate;

      return 'stale';
    });

    await Bun.sleep(1);
    await cache.set('k', 'fresh');
    release();
    expect(await wrapped).toBe('stale');
    expect(await cache.get('k')).toBe('fresh');
  });

  test('a del() during an in-flight wrap() stays invalidated', async () => {
    const cache = new Cache(new MemoryStore({ sweepIntervalMs: 0 }));
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const wrapped = cache.wrap('k', 60, async () => {
      await gate;

      return 'stale';
    });

    await Bun.sleep(1);
    await cache.del('k');
    release();
    await wrapped;
    expect(await cache.has('k')).toBe(false);
    // With no interference, the next wrap caches normally.
    expect(await cache.wrap('k', 60, () => 'v2')).toBe('v2');
    expect(await cache.get('k')).toBe('v2');
  });
});

describe('RedisModule', () => {
  test('fails startup with a clear error when Redis is unreachable', async () => {
    @Module({
      imports: [
        RedisModule.forRoot({
          url: 'redis://127.0.0.1:1',
          connectionTimeout: 500,
          autoReconnect: false,
        }),
      ],
    })
    class M {}
    await expect(Bunavel.create(M)).rejects.toThrow(/RedisModule: could not connect/);
  });
});

const REDIS_URL = process.env.TEST_REDIS_URL;

if (process.env.TEST_REQUIRE_SERVICES && !REDIS_URL)
  throw new Error('TEST_REDIS_URL is required when TEST_REQUIRE_SERVICES is set');

describe.skipIf(!REDIS_URL)('RedisModule + CacheModule against a real Redis', () => {
  test('default and named connections, health check, redis-backed cache, shutdown', async () => {
    class Svc {
      redis = inject(Redis);
      other = inject(RedisModule.token('other'));
      cache = inject(Cache);
      health = inject(RedisModule.manager());
    }
    @Module({
      imports: [
        RedisModule.forRoot(REDIS_URL!),
        RedisModule.forRootAsync({ name: 'other', useFactory: async () => ({ url: REDIS_URL }) }),
        CacheModule.forRoot({ store: 'redis', prefix: `bunavel-test:${crypto.randomUUID()}:` }),
      ],
      providers: [Svc],
    })
    class M {}
    const app = await Bunavel.create(M);
    const svc = app.get(Svc);

    expect(await svc.redis.ping()).toBe('PONG');
    expect(await svc.other.ping()).toBe('PONG');
    expect((await svc.health.check()).status).toBe('up');

    await svc.cache.set('obj', { a: 1 }, 5);
    expect(await svc.cache.get('obj')).toEqual({ a: 1 });
    expect(await svc.cache.has('obj')).toBe(true);
    expect(await svc.cache.del('obj')).toBe(true);

    let calls = 0;
    const v = await Promise.all([1, 2, 3].map(() => svc.cache.wrap('w', 5, () => (calls++, 'x'))));

    expect(v).toEqual(['x', 'x', 'x']);
    expect(calls).toBe(1);
    await svc.cache.del('w');

    await app.close();
    expect(svc.redis.connected).toBe(false);
  });
});
