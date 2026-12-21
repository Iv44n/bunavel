// bunavel/client: calls test/fixtures/client-app in process through the map `bunavel routes`
// wrote for it (src/api.routes.ts, kept current by test/client-routes.test.ts). What the calls
// accept and return at compile time is checked in test/types/client.ts.
import { beforeEach, describe, expect, test } from 'bun:test';
import { Bunavel } from 'bunavel';
import { ClientError, createClient } from 'bunavel/client';
import type { ApiRoutes } from './fixtures/client-app/src/api.routes';
import { AppModule } from './fixtures/client-app/src/app.module';
import { resetUsers } from './fixtures/client-app/src/users/users.controller';

const app = await Bunavel.create(AppModule);
const api = createClient<ApiRoutes>('http://local', { fetch: (req) => app.handle(req) });

const ada = {
  email: 'ada@x.dev',
  name: 'Ada',
  password: 'longenough',
  confirmPassword: 'longenough',
  birthday: '1815-12-10',
};

beforeEach(resetUsers);

describe('types and calls follow the controllers', () => {
  test('the body is the schema input; the result is the return type as JSON', async () => {
    const created = await api.post('/users', { body: ada });

    expect(created).toEqual({
      id: 1,
      email: 'ada@x.dev',
      name: 'Ada',
      role: 'member',
      birthday: '1815-12-10T00:00:00.000Z',
    });
  });

  test('coerced params take numbers; async handlers unwrap', async () => {
    await api.post('/users', { body: ada });

    const found = await api.get('/users/:id', { params: { id: 1 } });

    expect(found.email).toBe('ada@x.dev');
    expect((await api.get('/users/:id', { params: { id: '1' } })).id).toBe(1);
  });

  test('a query with defaults is optional; enums are checked', async () => {
    await api.post('/users', { body: ada });

    const page = await api.get('/users');

    expect(page.data).toHaveLength(1);
    expect((await api.get('/users', { query: { role: 'admin' } })).data).toHaveLength(0);
  });

  test('patch and delete; a void handler gives undefined', async () => {
    await api.post('/users', { body: ada });
    expect(
      (await api.patch('/users/:id', { params: { id: 1 }, body: { name: 'Ada L.' } })).name,
    ).toBe('Ada L.');

    const removed = await api.delete('/users/:id', { params: { id: 1 } });

    expect(removed).toBeUndefined();
  });

  test('without schemas: params from the path, JSON drops functions and turns Dates into strings', async () => {
    const health = await api.get('/misc/health');

    expect(health.ok).toBe(true);
    expect(await api.get('/misc/echo/:word', { params: { word: 'hi there' } })).toEqual({
      word: 'hi there',
    });
  });

  test("':from-:to' is one param named to; a rest param keeps its slashes", async () => {
    expect(await api.get('/misc/range/:from-:to', { params: { to: '1-5' } })).toEqual({
      to: '1-5',
    });
    expect(await api.get('/misc/files/*path', { params: { path: 'a/b c.txt' } })).toEqual({
      path: '/misc/files/a/b%20c.txt',
    });
  });

  test('a multipart route takes FormData', async () => {
    const form = new FormData();

    form.set('avatar', new File(['12345'], 'a.png', { type: 'image/png' }));
    expect(await api.post('/misc/avatar', { body: form })).toEqual({ size: 5 });
  });

  test("an empty string arrives as '' (text/plain), nothing as undefined", async () => {
    const raw = await app.handle(new Request('http://local/misc/empty'));

    expect(raw.headers.get('content-type')).toBe('text/plain;charset=utf-8');
    expect(await api.get('/misc/empty')).toBe('');
    expect(await api.delete('/users/:id', { params: { id: 1 } })).toBeUndefined();

    // A 204 has no content, whatever its content type says.
    const client = createClient<ApiRoutes>('http://h', {
      fetch: async () =>
        new Response(null, { status: 204, headers: { 'content-type': 'text/plain' } }),
    });

    expect(await client.get('/misc/empty')).toBeUndefined();
  });

  test('a handler returning a Response gives unknown, parsed by content type', async () => {
    const raw = await api.get('/misc/raw');

    expect(raw).toBe('plain');
  });

  test('a class sharing another controller name keeps its own types', async () => {
    const admins = await api.get('/admin/users');

    expect(admins).toEqual([{ id: 1, admin: true }]);
  });
});

describe('answers', () => {
  test('null is an empty answer: undefined; undefined keys are left out', async () => {
    expect(await api.get('/misc/maybe/:on', { params: { on: 'no' } })).toBeUndefined();
    expect(await api.get('/misc/maybe/:on', { params: { on: 'yes' } })).toEqual({ a: 1 });
  });

  test('a response schema strips what the handler returned', async () => {
    expect(await api.get('/misc/public')).toEqual({ id: 1 });
  });

  test('default exports and private handlers are callable', async () => {
    expect(await api.get('/defaults')).toEqual({ default: true });
    expect(await api.get('/misc/hidden')).toBe(1);
  });
});

describe('runtime', () => {
  test('a non-2xx answer rejects with ClientError: status, parsed body, response', async () => {
    const error = await api.get('/users/:id', { params: { id: 999 } }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ClientError);
    expect((error as ClientError).status).toBe(404);
    expect((error as ClientError).body).toMatchObject({ message: 'User 999 not found' });
    expect((error as ClientError).response.status).toBe(404);
  });

  test("the base URL's path is kept, and query arrays repeat", async () => {
    const seen: string[] = [];
    const client = createClient<ApiRoutes>('https://api.example.com/api/', {
      fetch: async (req) => {
        seen.push(req.url);

        return Response.json([]);
      },
    });

    await client.get('/admin/users');
    await client.get('/users', { query: { page: 2, role: undefined } });
    await createClient<{ 'GET /x': { schemas: {}; output: unknown; multipart: false } }>(
      'https://h',
      { fetch: async (req) => (seen.push(req.url), Response.json(null)) },
    ).get('/x', { query: { tag: ['a', 'b'] } });
    expect(seen).toEqual([
      'https://api.example.com/api/admin/users',
      'https://api.example.com/api/users?page=2',
      'https://h/x?tag=a&tag=b',
    ]);
  });

  test('FormData drops a content-type header (it needs its boundary)', async () => {
    const json = createClient<ApiRoutes>('http://local', {
      headers: { 'content-type': 'application/json' },
      fetch: (req) => app.handle(req),
    });
    const form = new FormData();

    form.set('avatar', new File(['123'], 'a.png', { type: 'image/png' }));
    expect(await json.post('/misc/avatar', { body: form })).toEqual({ size: 3 });
  });

  test('a string goes as it is under a non-JSON content type, else as JSON', async () => {
    expect(
      await api.post('/misc/text', { body: 'hello', headers: { 'content-type': 'text/plain' } }),
    ).toEqual({ got: 'hello', type: 'text/plain' });
    expect(await api.post('/misc/text', { body: 'hello' })).toEqual({
      got: '"hello"',
      type: 'application/json',
    });
  });

  test('a relative base URL needs a page origin; with one it resolves against it', async () => {
    expect(() => createClient<ApiRoutes>('/api')).toThrow('is not an absolute URL');

    const seen: string[] = [];
    const g = globalThis as { location?: unknown };

    g.location = { origin: 'https://site.test' };

    try {
      const client = createClient<ApiRoutes>('/api', {
        fetch: async (req) => (seen.push(req.url), Response.json({})),
      });

      await client.get('/misc/health');
    } finally {
      delete g.location;
    }

    expect(seen).toEqual(['https://site.test/api/misc/health']);
  });

  test('an absolute base URL ignores the page origin, even an opaque one', () => {
    const g = globalThis as { location?: unknown };

    g.location = { origin: 'null' };

    try {
      expect(() => createClient<ApiRoutes>('http://h/api')).not.toThrow();
      expect(() => createClient<ApiRoutes>('/api')).toThrow('is not an absolute URL');
      expect(() => createClient<ApiRoutes>('localhost:3000')).toThrow(
        'is not an http or https URL',
      );
    } finally {
      delete g.location;
    }
  });

  test("the base URL's query is kept; the call's is appended", async () => {
    let url = '';
    const client = createClient<ApiRoutes>('http://h/x?key=1#frag', {
      fetch: async (req) => ((url = req.url), Response.json({})),
    });

    await client.get('/users', { query: { page: 2 } });
    expect(url).toBe('http://h/x/users?key=1&page=2');
  });

  test("a Blob goes with its own type, not the client's content type", async () => {
    const types: (string | null)[] = [];
    const client = createClient<{
      'POST /upload': { schemas: {}; output: unknown; multipart: false };
    }>('http://h', {
      headers: { 'content-type': 'application/json' },
      fetch: async (req) => (types.push(req.headers.get('content-type')), Response.json({})),
    });

    await client.post('/upload', { body: new Blob(['x'], { type: 'image/png' }) });
    await client.post('/upload', { body: new Uint8Array([1]) });
    await client.post('/upload', {
      body: new Uint8Array([1]),
      headers: { 'content-type': 'application/octet-stream' },
    });
    expect(types).toEqual(['image/png', null, 'application/octet-stream']);
  });

  test("'', '.' and '..' are refused as path params", () => {
    for (const id of ['', '.', '..'])
      expect(() => api.get('/misc/echo/:word', { params: { word: id } })).toThrow(
        `path param "word" for /misc/echo/:word can't be`,
      );

    expect(() => api.get('/misc/files/*path', { params: { path: 'a/../b' } })).toThrow("can't be");
  });

  test("client headers, then the call's; a missing path param throws before sending", async () => {
    let headers: Headers | undefined;
    const client = createClient<ApiRoutes>('http://h', {
      headers: { authorization: 'Bearer a', 'x-a': '1' },
      fetch: async (req) => ((headers = req.headers), Response.json({})),
    });

    await client.get('/misc/health', { headers: { authorization: 'Bearer b' } });
    expect(headers?.get('authorization')).toBe('Bearer b');
    expect(headers?.get('x-a')).toBe('1');
    // Untyped on purpose: the runtime check behind the type.
    expect(() =>
      (client.get as (p: string, o: object) => Promise<unknown>)('/users/:id', { params: {} }),
    ).toThrow('missing path param "id"');
  });
});
