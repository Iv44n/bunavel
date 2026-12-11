// API versioning: URI, header, media-type and custom, VERSION_NEUTRAL, defaultVersion,
// controller-level versions, and 404s for versions nothing answers.
import { afterEach, describe, expect, test } from 'bun:test';
import { Controller, Get, Sse, VERSION_NEUTRAL, Version, type VersioningOptions } from 'bunavel';
import { listenLocal } from './fixtures/listen';
import { all, closeApps, make, Status, UsersV1, UsersV3 } from './fixtures/routing';

afterEach(closeApps);

describe('URI versioning', () => {
  test('each version is its own static route, with the default prefix', async () => {
    const app = await make({ type: 'uri' }, all);

    expect(await (await app.handle('/v1/users/7')).json()).toEqual({
      v: 1,
      id: '7',
      route: '/v1/users/:id',
      version: '1',
    });
    expect(((await (await app.handle('/v2/users/7')).json()) as { v: number }).v).toBe(2);
    expect(((await (await app.handle('/v3/users/7')).json()) as { v: number }).v).toBe(3);
    expect((await app.handle('/v4/users/7')).status).toBe(404);
    expect((await app.handle('/users/7')).status).toBe(404);
    // VERSION_NEUTRAL and unversioned routes have no version segment.
    expect(await (await app.handle('/users/ping')).json()).toEqual({ neutral: true });
    expect((await app.handle('/status')).status).toBe(200);
    expect(await (await app.handle('/v2/orders')).json()).toEqual({ orders: [], version: '2' });
    const res = await app.handle('/v2/users', { method: 'POST' });

    expect(await res.json()).toEqual({ created: true, version: '2' });
    const table = app.routes();

    expect(Object.keys(table)).toEqual(
      expect.arrayContaining(['/v1/users/:id', '/v2/users/:id', '/v3/users/:id', '/users/ping']),
    );
  });

  test('a custom prefix, or none', async () => {
    const custom = await make({ type: 'uri', prefix: 'version-' }, [UsersV1]);

    expect((await custom.handle('/version-2/users/1')).status).toBe(200);
    const bare = await make({ type: 'uri', prefix: false }, [UsersV1]);

    expect(((await (await bare.handle('/2/users/1')).json()) as { v: number }).v).toBe(2);
  });

  test('defaultVersion versions routes that name none', async () => {
    const app = await make({ type: 'uri', defaultVersion: '1' }, [Status, UsersV3]);

    expect((await app.handle('/v1/status')).status).toBe(200);
    expect((await app.handle('/status')).status).toBe(404);
    // A route's own VERSION_NEUTRAL still wins over the default.
    expect((await app.handle('/users/ping')).status).toBe(200);
  });

  test('over a real server: the versions are plain routes in Bun.serve', async () => {
    const app = await make({ type: 'uri' }, all);
    const server = await listenLocal(app);
    const v1 = await fetch(new URL('/v1/users/3', server.url));

    expect(((await v1.json()) as { v: number }).v).toBe(1);
    expect((await fetch(new URL('/v9/users/3', server.url))).status).toBe(404);
  });
});

describe('header versioning', () => {
  const header: VersioningOptions = { type: 'header', header: 'X-API-Version' };

  test('the header picks the handler; an unknown or missing version is a 404', async () => {
    const app = await make(header, all);
    const get = (v?: string) =>
      app.handle('/users/5', { headers: v === undefined ? {} : { 'x-api-version': v } });

    expect(await (await get('1')).json()).toMatchObject({
      v: 1,
      route: '/users/:id',
      version: '1',
    });
    expect(((await (await get('2')).json()) as { v: number }).v).toBe(2);
    expect(((await (await get('3')).json()) as { v: number }).v).toBe(3);
    expect((await get('9')).status).toBe(404);
    expect((await get()).status).toBe(404);
    // Paths without versioned handlers don't read the header at all.
    expect((await app.handle('/status', { headers: { 'x-api-version': '9' } })).status).toBe(200);
    expect((await app.handle('/users/ping', { headers: { 'x-api-version': '9' } })).status).toBe(
      200,
    );
  });

  test('a request naming no version is served as defaultVersion', async () => {
    const app = await make({ ...header, defaultVersion: '2' }, [UsersV1]);

    expect(((await (await app.handle('/users/1')).json()) as { v: number }).v).toBe(2);
    const res = await app.handle('/users/1', { headers: { 'x-api-version': '1' } });

    expect(((await res.json()) as { v: number }).v).toBe(1);
  });

  test('a neutral handler answers versions nothing else claims', async () => {
    @Controller('things')
    class Things {
      @Get()
      @Version('2')
      v2() {
        return 'two';
      }
      @Get()
      @Version(VERSION_NEUTRAL)
      any() {
        return 'any';
      }
    }
    const app = await make(header, [Things]);
    const as = async (v?: string) =>
      (await app.handle('/things', { headers: v ? { 'x-api-version': v } : {} })).text();

    expect(await as('2')).toBe('two');
    expect(await as('7')).toBe('any');
    expect(await as()).toBe('any');
  });

  test('over a real server', async () => {
    const app = await make(header, all);
    const server = await listenLocal(app);
    const res = await fetch(new URL('/users/1', server.url), { headers: { 'X-API-Version': '2' } });

    expect(((await res.json()) as { v: number }).v).toBe(2);
    const miss = await fetch(new URL('/users/1', server.url), {
      headers: { 'X-API-Version': '5' },
    });

    expect(miss.status).toBe(404);
    expect(await miss.json()).toMatchObject({ statusCode: 404 });
  });
});

describe('media-type versioning', () => {
  test('the Accept parameter picks the handler', async () => {
    const app = await make({ type: 'media-type', key: 'v=' }, all);
    const as = (accept: string) => app.handle('/users/1', { headers: { accept } });

    expect(((await (await as('application/json;v=1')).json()) as { v: number }).v).toBe(1);
    expect(((await (await as('application/json; v=2')).json()) as { v: number }).v).toBe(2);
    expect((await as('application/json;v=8')).status).toBe(404);
    // 'v=' must start a parameter: 'lev=2' names no version.
    expect((await as('application/json;lev=2')).status).toBe(404);
  });

  test('the default key is v=', async () => {
    const app = await make({ type: 'media-type' }, [UsersV1]);
    const res = await app.handle('/users/1', { headers: { accept: 'application/json;v=2' } });

    expect(((await res.json()) as { v: number }).v).toBe(2);
  });
});

describe('custom versioning', () => {
  test('a list is tried in order: the first version with a handler wins', async () => {
    const app = await make(
      {
        type: 'custom',
        extractor: (req) => new URL(req.url).searchParams.get('accept-versions')?.split(',') ?? [],
      },
      all,
    );
    const v = async (list: string) =>
      ((await (await app.handle(`/users/1?accept-versions=${list}`)).json()) as { v: number }).v;

    expect(await v('5,3,1')).toBe(3);
    expect(await v('2,1')).toBe(2);
    expect((await app.handle('/users/1?accept-versions=8,9')).status).toBe(404);
    expect((await app.handle('/users/1')).status).toBe(404);
  });

  test('a single version', async () => {
    const app = await make(
      { type: 'custom', extractor: (req) => req.headers.get('x-v') ?? undefined },
      [UsersV1],
    );
    const res = await app.handle('/users/1', { headers: { 'x-v': '1' } });

    expect(((await res.json()) as { v: number }).v).toBe(1);
  });
});

describe('@Sse and versions', () => {
  test('an SSE route is versioned like any other', async () => {
    @Controller('feed')
    class Feed {
      @Sse()
      @Version('2')
      async *stream() {
        yield { data: 'hi' };
      }
    }
    const app = await make({ type: 'uri' }, [Feed]);
    const res = await app.handle('/v2/feed');

    expect(res.headers.get('content-type')).toContain('text/event-stream');
    expect(await res.text()).toContain('data: hi');
  });
});
