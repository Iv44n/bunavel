import { afterAll, describe, expect, test } from 'bun:test';
import { RedisClient } from 'bun';
import { Cache, MemoryStore, RedisStore, type CacheStore } from 'bunavel/redis';

const REDIS_URL = process.env.TEST_REDIS_URL;

if (process.env.TEST_REQUIRE_SERVICES && !REDIS_URL)
  throw new Error('TEST_REDIS_URL is required when TEST_REQUIRE_SERVICES is set');

const clients: RedisClient[] = [];

afterAll(() => {
  for (const c of clients) c.close();
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The same tag suite on each store. `share` makes a second Cache on the same backend. */
const suites: [string, () => { cache: Cache; other: () => Cache }, boolean][] = [
  [
    'memory store',
    () => {
      const store = new MemoryStore({ sweepIntervalMs: 0 });

      return { cache: new Cache(store, 0, 'm:'), other: () => new Cache(store, 0, 'm:') };
    },
    true,
  ],
  [
    'redis store',
    () => {
      const prefix = `bunavel-test:${crypto.randomUUID()}:`;

      const connect = () => {
        const client = new RedisClient(REDIS_URL);

        clients.push(client);

        return new Cache(new RedisStore(client), 0, prefix);
      };

      return { cache: connect(), other: connect };
    },
    !!REDIS_URL,
  ],
];

for (const [name, make, enabled] of suites) {
  describe.skipIf(!enabled)(`cache tags (${name})`, () => {
    test('invalidateTags() deletes the entries stored under any of the tags', async () => {
      const { cache } = make();

      await cache.set('u1', { id: 1 }, { ttl: 30, tags: ['user:1', 'users'] });
      await cache.set('u2', { id: 2 }, { tags: ['user:2', 'users'] });
      await cache.set('plain', 'x', 30);

      expect(await cache.invalidateTags(['user:1'])).toBe(1);
      expect(await cache.get('u1')).toBeUndefined();
      expect(await cache.get('u2')).toEqual({ id: 2 });

      // Each key is counted once, whatever number of its tags is invalidated.
      await cache.set('u1', { id: 1 }, { tags: ['user:1', 'users'] });
      expect(await cache.invalidateTags(['users', 'user:1'])).toBe(2);
      expect(await cache.has('u2')).toBe(false);
      expect(await cache.get('plain')).toBe('x');
      expect(await cache.invalidateTags(['users'])).toBe(0);
      expect(await cache.invalidateTags([])).toBe(0);
    });

    test('a wrap() with tags stores under them, and an invalidation while it runs wins', async () => {
      const { cache } = make();

      expect(await cache.wrap('w', { ttl: 30, tags: ['t'] }, () => 1)).toBe(1);
      expect(await cache.invalidateTags(['t'])).toBe(1);

      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      const pending = cache.wrap('w', { tags: ['t'] }, async () => {
        await gate;

        return 'stale';
      });

      await sleep(20);
      await cache.invalidateTags(['t']);
      release();
      expect(await pending).toBe('stale');
      expect(await cache.get('w')).toBeUndefined();
    });

    test('an invalidation from another Cache on the same store wins over a wrap() in flight', async () => {
      const { cache, other } = make();
      const second = other();
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      const pending = cache.wrap('w', { tags: ['t'] }, async () => {
        await gate;

        return 'stale';
      });

      await sleep(20);
      await second.invalidateTags(['t']);
      release();
      expect(await pending).toBe('stale');
      expect(await cache.get('w')).toBeUndefined();

      // Untouched since: the next wrap() stores.
      expect(await cache.wrap('w', { tags: ['t'] }, () => 'fresh')).toBe('fresh');
      expect(await second.get('w')).toBe('fresh');
    });

    test('a set() and an invalidation never leave an entry outside its tag', async () => {
      const { cache } = make();
      const writes = Array.from({ length: 50 }, (_, i) =>
        cache.set(`k${i}`, i, { ttl: 30, tags: ['race'] }),
      );
      const invalidations = Array.from({ length: 10 }, () => cache.invalidateTags(['race']));

      await Promise.all([...writes, ...invalidations]);
      // Whatever survived the race is in the tag: one more invalidation clears every key.
      await cache.invalidateTags(['race']);

      for (let i = 0; i < 50; i++) expect(await cache.has(`k${i}`)).toBe(false);
    });

    test('tags and TTLs are checked', async () => {
      const { cache } = make();

      await expect(cache.set('k', 1, { tags: [''] })).rejects.toThrow(/non-empty string/);
      await expect(cache.set('k', 1, { ttl: -1, tags: ['t'] })).rejects.toThrow(RangeError);
      await expect(cache.invalidateTags([1 as unknown as string])).rejects.toThrow(/non-empty/);
      await expect(cache.wrap('k', { tags: [''] }, () => 1)).rejects.toThrow(/non-empty/);
    });
  });
}

for (const [name, make, enabled] of suites) {
  describe.skipIf(!enabled)(`cache tags, cleanup (${name})`, () => {
    test('a deleted key, or one written again without tags, leaves its tags', async () => {
      const { cache } = make();

      await cache.set('a', 1, { tags: ['t'] });
      await cache.del('a');
      await cache.set('a', 2);
      await cache.set('b', 1, { tags: ['t', 'u'] });
      await cache.set('b', 2, { tags: ['u'] });
      expect(await cache.invalidateTags(['t'])).toBe(0);
      expect(await cache.get('a')).toBe(2);
      expect(await cache.get('b')).toBe(2);
      expect(await cache.invalidateTags(['u'])).toBe(1);
    });

    test('an invalidation of another tag leaves a wrap() in flight storing', async () => {
      const { cache } = make();
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      const pending = cache.wrap('w', { tags: ['mine'] }, async () => {
        await gate;

        return 'fresh';
      });

      await sleep(20);
      await cache.invalidateTags(['other']);
      release();
      await pending;
      expect(await cache.get('w')).toBe('fresh');
    });

    test("keys starting with '@tag' are refused; a TTL that isn't a number throws RangeError", async () => {
      const { cache } = make();

      await expect(cache.set('@tag:x', 1)).rejects.toThrow(/reserved for tags/);
      await expect(cache.get('@tagv:x')).rejects.toThrow(/reserved for tags/);
      await expect(cache.wrap('@tagk:x', 5, () => 1)).rejects.toThrow(/reserved for tags/);
      await expect(cache.set('k', 1, '5' as unknown as number)).rejects.toThrow(RangeError);
      await expect(cache.set('k', 1, null as unknown as number)).rejects.toThrow(RangeError);
      await expect(cache.wrap('k', '5' as unknown as number, () => 1)).rejects.toThrow(RangeError);
    });
  });
}

describe('cache tags (memory store internals)', () => {
  test('the sweep prunes tag members that expired', async () => {
    const store = new MemoryStore({ sweepIntervalMs: 0 });
    const cache = new Cache(store);

    await cache.set('a', 1, { ttl: 0.01, tags: ['t'] });
    await cache.set('b', 1, { tags: ['t'] });
    await sleep(20);
    expect(store.sweep()).toBe(1);
    expect(await cache.invalidateTags(['t'])).toBe(1);
  });
});

describe('a store without tags', () => {
  class PlainStore implements CacheStore {
    private readonly inner = new MemoryStore({ sweepIntervalMs: 0 });

    get(key: string) {
      return this.inner.get(key);
    }
    set(key: string, value: string, ttl: number) {
      return this.inner.set(key, value, ttl);
    }
    del(key: string) {
      return this.inner.del(key);
    }
    has(key: string) {
      return this.inner.has(key);
    }
  }

  test('fails clearly when tags are used, and works without them', async () => {
    const cache = new Cache(new PlainStore());

    await cache.set('k', 1);
    expect(await cache.get('k')).toBe(1);
    await expect(cache.set('k', 1, { tags: ['t'] })).rejects.toThrow(
      /the cache store \(PlainStore\) does not support tags/,
    );
    await expect(cache.invalidateTags(['t'])).rejects.toThrow(/does not support tags/);
    await expect(cache.wrap('k2', { tags: ['t'] }, () => 1)).rejects.toThrow(
      /does not support tags/,
    );
    expect(await cache.wrap('k2', { ttl: 5 }, () => 2)).toBe(2);
  });
});
