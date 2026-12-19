import { afterEach, describe, expect, test } from 'bun:test';
import { Cache, CacheModule } from 'bunavel/redis';
import { cleanup, get, make, runs } from './fixtures/cache-http-app';

afterEach(cleanup);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('CacheInterceptor', () => {
  test('a repeat GET is answered from the cache, with its status, content headers and body', async () => {
    const app = await make();
    const first = await get(app, '/c/plain');

    expect(first.status).toBe(200);
    expect(first.headers.get('x-cache')).toBe('MISS');
    expect(first.headers.get('x-run')).toBe('yes');
    const body = await first.json();

    expect(body).toEqual({ n: 1, query: {} });

    const again = await get(app, '/c/plain');

    expect(again.status).toBe(200);
    expect(again.headers.get('x-cache')).toBe('HIT');
    expect(again.headers.get('etag')).toBe('"v1"');
    expect(again.headers.get('content-type')).toContain('application/json');
    // Only the headers that describe the content are stored.
    expect(again.headers.get('x-run')).toBeNull();
    expect(await again.json()).toEqual(body);
    expect(runs('plain')).toBe(1);
  });

  test('the key is the path and the sorted query', async () => {
    const app = await make();

    await get(app, '/c/plain?b=2&a=1');
    const same = await get(app, '/c/plain?a=1&b=2');

    expect(same.headers.get('x-cache')).toBe('HIT');
    const other = await get(app, '/c/plain?a=2');

    expect(other.headers.get('x-cache')).toBe('MISS');
    expect(runs('plain')).toBe(2);
  });

  test('HEAD shares the GET entry', async () => {
    const app = await make();

    await get(app, '/c/plain');
    const head = await app.handle('/c/plain', { method: 'HEAD' });

    expect(head.status).toBe(200);
    expect(head.headers.get('x-cache')).toBe('HIT');
    expect(runs('plain')).toBe(1);
  });

  test('other methods, failures and other statuses are not cached', async () => {
    const app = await make();

    await app.handle('/c/plain', { method: 'POST' });
    const post = await app.handle('/c/plain', { method: 'POST' });

    expect(post.headers.get('x-cache')).toBeNull();
    expect(runs('post')).toBe(2);

    expect((await get(app, '/c/missing')).status).toBe(404);
    expect((await get(app, '/c/missing')).status).toBe(404);
    expect(runs('missing')).toBe(2);

    expect((await get(app, '/c/created')).status).toBe(500);
    expect((await get(app, '/c/created')).status).toBe(500);
    expect(runs('created')).toBe(2);
  });

  test('a private, no-store or cookie-setting response is not cached', async () => {
    const app = await make();

    for (const path of ['/c/private', '/c/no-store', '/c/cookie']) {
      const first = await get(app, path);

      expect(first.headers.get('x-cache')).toBe('MISS');
      await get(app, path);
    }

    expect(runs('private')).toBe(2);
    expect(runs('no-store')).toBe(2);
    expect(runs('cookie')).toBe(2);
    // The cookie of each request still goes out, once.
    expect((await get(app, '/c/cookie')).headers.getSetCookie()).toEqual([
      'seen=1; Path=/; SameSite=Lax',
    ]);
  });

  test("a handler's own Response is cached, and so is an empty one", async () => {
    const app = await make();

    expect(await (await get(app, '/c/response')).text()).toBe('text 1');
    const again = await get(app, '/c/response');

    expect(await again.text()).toBe('text 1');
    expect(again.headers.get('content-type')).toBe('text/plain');
    expect(again.headers.get('x-own')).toBeNull();

    expect((await get(app, '/c/empty')).status).toBe(204);
    const empty = await get(app, '/c/empty');

    expect(empty.status).toBe(204);
    expect(empty.headers.get('x-cache')).toBe('HIT');
    expect(await empty.text()).toBe('');
    expect(runs('empty')).toBe(1);
  });

  test('streams, SSE and bodies over maxBodySize are sent whole but not cached', async () => {
    const app = await make();

    for (let i = 0; i < 2; i++) {
      expect(await (await get(app, '/c/stream')).text()).toBe('streamed');
      expect(await (await get(app, '/c/big')).text()).toBe('x'.repeat(2048) + (i + 1));
      expect(await (await get(app, '/c/big-response')).text()).toBe('y'.repeat(4096) + (i + 1));
      const sse = await get(app, '/c/events');

      expect(sse.headers.get('content-type')).toContain('text/event-stream');
      expect(sse.headers.get('x-cache')).toBeNull();
      expect(await sse.text()).toContain('data: tick');
    }

    expect(runs('stream')).toBe(2);
    expect(runs('big')).toBe(2);
    expect(runs('big-response')).toBe(2);
    expect(runs('events')).toBe(2);
  });

  test('@CacheTTL() sets how long an entry lives', async () => {
    const app = await make();

    await get(app, '/c/ttl');
    expect((await get(app, '/c/ttl')).headers.get('x-cache')).toBe('HIT');
    await sleep(80);
    expect((await get(app, '/c/ttl')).headers.get('x-cache')).toBe('MISS');
    expect(runs('ttl')).toBe(2);
  });

  test('@CacheKey() replaces the key', async () => {
    const app = await make();

    await get(app, '/c/fixed?a=1');
    expect((await get(app, '/c/fixed?b=2')).headers.get('x-cache')).toBe('HIT');
    expect(await app.get(Cache).has('http:fixed-key')).toBe(true);
  });

  test('@CacheVary() adds request headers to the key', async () => {
    const app = await make();

    const en = await get(app, '/c/lang', { 'accept-language': 'en' });
    const fr = await get(app, '/c/lang', { 'accept-language': 'fr' });
    const enAgain = await get(app, '/c/lang', { 'accept-language': 'en' });

    expect(((await fr.json()) as { lang: string }).lang).toBe('fr');
    expect(enAgain.headers.get('x-cache')).toBe('HIT');
    expect(await enAgain.json()).toEqual(await en.json());
    expect(runs('lang')).toBe(2);
  });

  test('requests with Authorization pass through unless the route opts in, keyed per user', async () => {
    const app = await make();
    const alice = { authorization: 'Bearer alice' };
    const bob = { authorization: 'Bearer bob' };

    await get(app, '/c/me', alice);
    const me = await get(app, '/c/me', alice);

    expect(me.headers.get('x-cache')).toBeNull();
    expect(runs('me')).toBe(2);

    await get(app, '/c/mine', alice);
    const forBob = await get(app, '/c/mine', bob);
    const forAlice = await get(app, '/c/mine', alice);

    expect(((await forBob.json()) as { user: unknown }).user).toEqual({ id: 'bob' });
    expect(forAlice.headers.get('x-cache')).toBe('HIT');
    expect(((await forAlice.json()) as { user: unknown }).user).toEqual({ id: 'alice' });
    expect(runs('mine')).toBe(2);
  });

  test('@NoCache() keeps a route out', async () => {
    const app = await make();

    await get(app, '/c/off');
    expect((await get(app, '/c/off')).headers.get('x-cache')).toBeNull();
    expect(runs('off')).toBe(2);
  });

  test('as a global interceptor it covers every route; twice is the same as once', async () => {
    const app = await make({}, { global: true });

    await get(app, '/g/one');
    expect((await get(app, '/g/one')).headers.get('x-cache')).toBe('HIT');
    await get(app, '/g/twice');
    expect((await get(app, '/g/twice')).headers.get('x-cache')).toBe('HIT');
    await get(app, '/g/off');
    await get(app, '/g/off');
    expect([runs('g-one'), runs('g-twice'), runs('g-off')]).toEqual([1, 1, 2]);
    expect(await app.get(Cache).has('http:localhost/g/twice')).toBe(true);
  });

  test('the header can be renamed or left out', async () => {
    const renamed = await make({ http: { header: 'X-From-Cache' } });

    await get(renamed, '/c/plain');
    expect((await get(renamed, '/c/plain')).headers.get('x-from-cache')).toBe('HIT');

    const none = await make({ http: { header: false } });
    const res = await get(none, '/c/plain');

    expect(res.headers.get('x-cache')).toBeNull();
  });

  test('more headers can be stored; Set-Cookie never', async () => {
    const app = await make({ http: { headers: ['X-Run'] } });

    await get(app, '/c/plain');
    expect((await get(app, '/c/plain')).headers.get('x-run')).toBe('yes');
    expect(() => CacheModule.forRoot({ http: { headers: ['set-cookie'] } })).toThrow(
      /never stored/,
    );
    expect(() => CacheModule.forRoot({ http: { maxBodySize: -1 } })).toThrow(RangeError);
  });
});
