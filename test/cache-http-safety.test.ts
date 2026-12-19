import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { Bunavel, Controller, Get, Module, UseInterceptors } from 'bunavel';
import { Cache, CacheInterceptor, CacheModule, MemoryStore } from 'bunavel/redis';
import { cleanup, get, make, runs } from './fixtures/cache-http-app';

afterEach(cleanup);

// Each test is a regression for a way one request's answer could reach another.
describe('CacheInterceptor keeps answers to the requests they belong to', () => {
  test('a request with a Cookie passes through: one session never gets another one’s page', async () => {
    const app = await make();
    const alice = await get(app, '/s/hello', { cookie: 'sid=alice' });
    const bob = await get(app, '/s/hello', { cookie: 'sid=bob' });

    expect(await alice.text()).toBe('hello alice 1');
    expect(await bob.text()).toBe('hello bob 2');
    expect(bob.headers.get('x-cache')).toBeNull();
    expect(await app.get(Cache).has('http:localhost/s/hello')).toBe(false);
  });

  test('a request a guard found a user for passes through, whatever its headers', async () => {
    const app = await make();

    await get(app, '/s/whoami', { 'x-user': 'alice' });
    const bob = await get(app, '/s/whoami', { 'x-user': 'bob' });

    expect(((await bob.json()) as { user: unknown }).user).toEqual({ id: 'bob' });
    expect(runs('whoami')).toBe(2);
  });

  test('HEAD reads the GET entry but never writes it', async () => {
    const app = await make();
    // A GET handler that answers HEAD differently.
    const head = await app.handle('/s/head-branch', { method: 'HEAD' });

    expect(head.headers.get('x-cache')).toBe('MISS');
    const getRes = await get(app, '/s/head-branch');

    expect(getRes.status).toBe(200);
    expect(await getRes.json()).toEqual({ full: true });
    const headAgain = await app.handle('/s/head-branch', { method: 'HEAD' });

    expect(headAgain.headers.get('x-cache')).toBe('HIT');
    expect(headAgain.status).toBe(200);
    expect(runs('head-branch')).toBe(2);
  });

  test('an explicit @Head() route never stores what GET serves', async () => {
    const app = await make();

    expect((await app.handle('/s/explicit', { method: 'HEAD' })).status).toBe(204);
    const res = await get(app, '/s/explicit');

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ n: 1 });
  });

  test('the host is part of the key: a Host header never poisons Location for others', async () => {
    const app = await make();
    const evil = await app.handle('http://evil.example/s/located');

    expect(evil.headers.get('location')).toBe('http://evil.example/next');
    const good = await get(app, '/s/located');

    expect(good.headers.get('x-cache')).toBe('MISS');
    expect(good.headers.get('location')).toBe('http://localhost/next');
    expect((await get(app, '/s/located')).headers.get('x-cache')).toBe('HIT');
  });

  test("route keys are apart from the app's keys, and a foreign entry is a miss", async () => {
    const app = await make();
    const cache = app.get(Cache);

    await cache.set('cat:7', { name: 'Tom' });
    const res = await get(app, '/s/cat/7');

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ id: '7', n: 1 });
    expect(await cache.get('cat:7')).toEqual({ name: 'Tom' });

    // Something that isn't a stored response under a route key: served by the handler.
    await cache.set('http:cat:8', { status: 'nope' });
    const other = await get(app, '/s/cat/8');

    expect(other.status).toBe(200);
    expect(await other.json()).toEqual({ id: '8', n: 2 });
  });

  test("a response that varies on a header the key doesn't hold is not stored", async () => {
    const app = await make();

    await get(app, '/s/vary-lang', { 'accept-language': 'fr' });
    const en = await get(app, '/s/vary-lang', { 'accept-language': 'en' });

    expect(((await en.json()) as { lang: string }).lang).toBe('en');
    expect(runs('vary-lang')).toBe(2);

    // Keyed on it with @CacheVary(): stored, one entry per language.
    await get(app, '/s/vary-lang-keyed', { 'accept-language': 'fr' });
    const fr = await get(app, '/s/vary-lang-keyed', { 'accept-language': 'fr' });

    expect(fr.headers.get('x-cache')).toBe('HIT');
    expect(fr.headers.get('vary')).toBe('Accept-Language');
  });

  test('outside HTTP (a message, a resolver) it stands aside', async () => {
    const app = await make();
    const interceptor = app.get(CacheInterceptor);
    const rpc = { pattern: 'cats.find', getData: () => ({}) };
    const out = await interceptor.intercept(rpc as never, () => Promise.resolve('handled'));

    expect(out).toBe('handled');
  });
});

describe('CacheInterceptor bounds', () => {
  test('a route without @CacheTTL() keeps its entry for http.ttl (60 s by default)', async () => {
    const store = new MemoryStore({ sweepIntervalMs: 0, maxEntries: 100 });
    const set = spyOn(store, 'set');
    const app = await make({ store });

    await get(app, '/c/plain');
    expect(set.mock.calls[0]?.[2]).toBe(60);

    const custom = await make({ store, http: { ttl: 5 } });

    await get(custom, '/c/plain?x=1');
    expect(set.mock.calls.at(-1)?.[2]).toBe(5);
  });

  test('warns once when the memory store has no maxEntries', async () => {
    const warn = spyOn(console, 'warn').mockImplementation(() => {});

    try {
      @Controller('/')
      @UseInterceptors(CacheInterceptor)
      class C {
        @Get('/a')
        a() {
          return 'a';
        }
      }
      @Module({ imports: [CacheModule.forRoot()], controllers: [C] })
      class M {}
      const app = await Bunavel.create(M);

      await app.handle('/a');
      await app.handle('/a');
      const warnings = warn.mock.calls.filter((c) => String(c[0]).includes('maxEntries'));

      expect(warnings).toHaveLength(1);
      await app.close();
    } finally {
      warn.mockRestore();
    }
  });
});
