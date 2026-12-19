import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { Bunavel, Controller, Get, Module, UseInterceptors } from 'bunavel';
import {
  Cache,
  CacheInterceptor,
  CacheModule,
  CacheTags,
  MemoryStore,
  type CacheStore,
} from 'bunavel/redis';
import { cleanup, get, make, runs, t } from './fixtures/cache-http-app';

afterEach(cleanup);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('CacheInterceptor under concurrency', () => {
  test('concurrent misses of one key run the handler once', async () => {
    const app = await make();
    let open!: () => void;

    t.gate = new Promise<void>((r) => (open = r));
    const pending = Array.from({ length: 5 }, () => get(app, '/c/slow'));

    await sleep(20);
    open();
    const responses = await Promise.all(pending);
    const bodies = await Promise.all(responses.map((r) => r.json()));

    expect(bodies).toEqual(Array.from({ length: 5 }, () => ({ n: 1 })));
    expect(runs('slow')).toBe(1);
    expect(responses.map((r) => r.headers.get('x-cache')).sort()).toEqual([
      'HIT',
      'HIT',
      'HIT',
      'HIT',
      'MISS',
    ]);
  });

  test('a response that cannot be shared is not: each waiting request runs its own', async () => {
    const app = await make();
    let open!: () => void;

    t.gate = new Promise<void>((r) => (open = r));
    const pending = Array.from({ length: 3 }, () => get(app, '/c/slow-private'));

    await sleep(20);
    open();
    const bodies = (await Promise.all((await Promise.all(pending)).map((r) => r.json()))) as {
      n: number;
    }[];

    expect(bodies.map((b) => b.n).sort()).toEqual([1, 2, 3]);
  });

  test("the first request's failure is its own: the waiting requests run theirs", async () => {
    const app = await make();
    let open!: () => void;

    t.gate = new Promise<void>((r) => (open = r));
    const pending = Array.from({ length: 3 }, () => get(app, '/c/slow-fail'));

    await sleep(20);
    open();
    const statuses = (await Promise.all(pending)).map((r) => r.status).sort();

    expect(statuses).toEqual([200, 200, 500]);
  });

  test('a request after an invalidation never joins the computation it made stale', async () => {
    const app = await make();
    let open!: () => void;

    t.gate = new Promise<void>((r) => (open = r));
    const before = get(app, '/s/slow-tagged');

    await sleep(20);
    await app.get(Cache).invalidateTags(['slow']);
    const after = get(app, '/s/slow-tagged');

    await sleep(20);
    // Its own handler, not a seat on the first one's.
    expect(runs('slow-tagged')).toBe(2);
    open();
    expect(await (await before).json()).toEqual({ n: 1 });
    expect(await (await after).json()).toEqual({ n: 2 });
    const next = await get(app, '/s/slow-tagged');

    expect(next.headers.get('x-cache')).toBe('HIT');
    expect(await next.json()).toEqual({ n: 2 });
  });

  test('a key whose response could not be cached skips the queue for a while', async () => {
    const app = await make();

    t.gate = Promise.resolve();
    await get(app, '/c/slow-private');

    let open!: () => void;

    t.gate = new Promise<void>((r) => (open = r));
    const pending = Array.from({ length: 3 }, () => get(app, '/c/slow-private'));

    await sleep(20);
    // All three handlers run at once, none waits for another to finish.
    expect(runs('slow-private')).toBe(4);
    open();
    await Promise.all(pending);
  });
});

describe('CacheInterceptor tags', () => {
  test('@CacheTags() tags the entry; invalidateTags() drops it', async () => {
    const app = await make();
    const cache = app.get(Cache);

    await get(app, '/c/users/1');
    await get(app, '/c/users/2');
    expect((await get(app, '/c/users/1')).headers.get('x-cache')).toBe('HIT');
    expect(await cache.invalidateTags(['user:1'])).toBe(1);
    expect((await get(app, '/c/users/1')).headers.get('x-cache')).toBe('MISS');
    expect((await get(app, '/c/users/2')).headers.get('x-cache')).toBe('HIT');
    expect(runs('user:1')).toBe(2);
  });

  test('tags on a store without tag support fail the request clearly', async () => {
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
    @Controller('/')
    @UseInterceptors(CacheInterceptor)
    class Tagged {
      @Get('/tagged')
      @CacheTags(['t'])
      tagged() {
        return 'ok';
      }
    }
    @Module({ imports: [CacheModule.forRoot({ store: new PlainStore() })], controllers: [Tagged] })
    class M {}
    const app = await Bunavel.create(M);
    const errors: unknown[] = [];

    app.useGlobalFilters({
      catch: (error: unknown) => {
        errors.push(error);

        return new Response('failed', { status: 500 });
      },
    });
    expect((await app.handle('/tagged')).status).toBe(500);
    expect(String(errors[0])).toContain('does not support tags');
    await app.close();
  });
});

describe('CacheInterceptor with a stalled store', () => {
  class StalledStore implements CacheStore {
    stall = true;
    async get(): Promise<string | null> {
      return this.stall ? new Promise<never>(() => {}) : null;
    }
    async set(): Promise<void> {
      return new Promise<never>(() => {});
    }
    async del() {
      return false;
    }
    async has() {
      return false;
    }
  }

  test('answers within http.timeout, without the cache, reading or writing', async () => {
    const warn = spyOn(console, 'warn').mockImplementation(() => {});

    try {
      const app = await make({ store: new StalledStore(), http: { timeout: 30 } });
      const started = Date.now();
      const res = await get(app, '/c/plain');

      expect(res.status).toBe(200);
      expect(res.headers.get('x-cache')).toBe('MISS');
      expect(Date.now() - started).toBeLessThan(1000);

      // Reads answer, the write stalls: the response still goes out.
      const writes = new StalledStore();

      writes.stall = false;
      const other = await make({ store: writes, http: { timeout: 30 } });
      const written = await get(other, '/c/plain?w=1');

      expect(written.status).toBe(200);
      expect(warn).toHaveBeenCalledTimes(2);
    } finally {
      warn.mockRestore();
    }
  });
});

describe('CacheInterceptor with a failing store', () => {
  test('serves the request without the cache', async () => {
    class DownStore implements CacheStore {
      async get(): Promise<string | null> {
        throw new Error('store down');
      }
      async set() {
        throw new Error('store down');
      }
      async del() {
        return false;
      }
      async has() {
        return false;
      }
    }
    @Controller('/')
    @UseInterceptors(CacheInterceptor)
    class C {
      n = 0;
      @Get('/x')
      x() {
        return { n: ++this.n };
      }
    }
    @Module({ imports: [CacheModule.forRoot({ store: new DownStore() })], controllers: [C] })
    class M {}
    const app = await Bunavel.create(M);
    const res = await app.handle('/x');

    expect(res.status).toBe(200);
    expect(res.headers.get('x-cache')).toBe('MISS');
    expect(await (await app.handle('/x')).json()).toEqual({ n: 2 });
    await app.close();
  });
});

const REDIS_URL = process.env.TEST_REDIS_URL;

if (process.env.TEST_REQUIRE_SERVICES && !REDIS_URL)
  throw new Error('TEST_REDIS_URL is required when TEST_REQUIRE_SERVICES is set');

describe.skipIf(!REDIS_URL)('CacheInterceptor against a real Redis', () => {
  const options = () => ({
    store: 'redis' as const,
    prefix: `bunavel-test:${crypto.randomUUID()}:`,
  });

  test('caches, replays and invalidates by tag', async () => {
    const app = await make(options(), { redisUrl: REDIS_URL });

    const first = await get(app, '/c/users/7');

    expect(first.headers.get('x-cache')).toBe('MISS');
    const again = await get(app, '/c/users/7');

    expect(again.headers.get('x-cache')).toBe('HIT');
    expect(await again.json()).toEqual({ id: '7', n: 1 });
    expect(await app.get(Cache).invalidateTags(['user:7'])).toBe(1);
    expect((await get(app, '/c/users/7')).headers.get('x-cache')).toBe('MISS');
  });

  test('concurrent misses run the handler once', async () => {
    const app = await make(options(), { redisUrl: REDIS_URL });
    let open!: () => void;

    t.gate = new Promise<void>((r) => (open = r));
    const pending = Array.from({ length: 4 }, () => get(app, '/c/slow'));

    await sleep(20);
    open();
    await Promise.all(pending);
    expect(runs('slow')).toBe(1);
    expect((await get(app, '/c/slow')).headers.get('x-cache')).toBe('HIT');
  });
});
