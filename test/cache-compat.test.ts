import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import type { Context } from 'bunavel';
import { Cache, MemoryStore, RedisStore, type CacheStore, type Redis } from 'bunavel/redis';
import { httpCacheKey } from '../packages/redis/src/utils/http-cache-key';
import { cleanup, get, make, runs } from './fixtures/cache-http-app';

afterEach(cleanup);

const ctxFor = (url: string, version?: string) =>
  ({ req: new Request(url), route: { version } }) as unknown as Context;

describe('route cache keys', () => {
  test('a version is never mistaken for part of a path', () => {
    const versioned = httpCacheKey(ctxFor('http://h/items/latest', '1'));
    const pathy = httpCacheKey(ctxFor('http://h/items/latest@1'));

    expect(versioned).not.toBe(pathy);
    expect(versioned).toBe('v="1"|h/items/latest');
  });
});

describe('Cache keys, as before', () => {
  test('non-string keys are coerced; only the tag prefixes are reserved', async () => {
    const cache = new Cache(new MemoryStore({ sweepIntervalMs: 0 }), 0, 'p:');

    await cache.set(42 as unknown as string, 'n');
    expect(await cache.get('42')).toBe('n');
    expect(await cache.has(42 as unknown as string)).toBe(true);
    await cache.set('@tagline', 'ok');
    expect(await cache.get('@tagline')).toBe('ok');
    await expect(cache.set('@tagk:x', 1)).rejects.toThrow(/reserved for tags/);
  });
});

describe('RedisStore without tags', () => {
  /** A client that answers plain commands and refuses scripts, as a server denying EVAL. */
  const fakeClient = () => {
    const data = new Map<string, string>();
    const sent: string[] = [];
    const client = {
      get: async (k: string) => data.get(k) ?? null,
      set: async (k: string, v: string) => (data.set(k, v), 'OK'),
      del: async (k: string) => (data.delete(k) ? 1 : 0),
      exists: async (k: string) => data.has(k),
      send: async (command: string) => {
        sent.push(command);
        throw new Error('NOPERM this user has no permissions to run the command');
      },
    };

    return { client: client as unknown as Redis, sent };
  };

  test('an app that never uses tags runs no script', async () => {
    const { client, sent } = fakeClient();
    const cache = new Cache(new RedisStore(client));

    await cache.set('a', 1, 30);
    expect(await cache.get('a')).toBe(1);
    expect(await cache.wrap('b', 30, () => 2)).toBe(2);
    expect(await cache.del('a')).toBe(true);
    expect(sent).toEqual([]);
  });
});

describe('CacheInterceptor and statuses', () => {
  test('a 304 or an error does not stop the key from being cached later', async () => {
    const app = await make();

    expect((await get(app, '/s/flaky-status')).status).toBe(304);
    expect((await get(app, '/s/flaky-status')).status).toBe(200);
    const third = await get(app, '/s/flaky-status');

    expect(third.headers.get('x-cache')).toBe('HIT');
    expect(runs('flaky-status')).toBe(2);
  });
});

describe('CacheInterceptor with Redis down', () => {
  class DeadStore implements CacheStore {
    reads = 0;
    async get(): Promise<string | null> {
      this.reads++;

      return new Promise<never>(() => {});
    }
    async set() {}
    async del() {
      return false;
    }
    async has() {
      return false;
    }
  }

  test('after a timeout the store is left alone for a while, with one log line', async () => {
    const store = new DeadStore();
    const app = await make({ store, http: { timeout: 20 } });
    const warn = spyOn(console, 'warn').mockImplementation(() => {});

    try {
      await get(app, '/c/plain');
      const started = Date.now();

      for (let i = 0; i < 5; i++) expect((await get(app, `/c/plain?i=${i}`)).status).toBe(200);

      // No waiting on the store, and no more reads during the cool-off.
      expect(Date.now() - started).toBeLessThan(100);
      expect(store.reads).toBe(1);
      const lines = warn.mock.calls.filter((c) => String(c[0]).includes('cache store failed'));

      expect(lines).toHaveLength(1);
    } finally {
      warn.mockRestore();
    }
  });
});
