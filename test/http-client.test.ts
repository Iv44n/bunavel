import { beforeEach, describe, expect, test } from 'bun:test';
import { HttpClient } from 'bunavel/http-client';
import { base, rejection, resetServer, seen } from './fixtures/http-client-server';

beforeEach(resetServer);

const client = (options: ConstructorParameters<typeof HttpClient>[0] = {}) =>
  new HttpClient({ baseUrl: base, ...options });

describe('requests', () => {
  test('a typed JSON response from a path under the base URL', async () => {
    const res = await client({ baseUrl: `${base}/` }).get<{ id: number; name: string }>('/user');

    expect(res.status).toBe(200);
    expect(res.ok).toBe(true);
    expect(res.data.name).toBe('Ada');
    expect(res.attempts).toBe(1);
    expect(res.url).toBe(`${base}/user`);
  });

  test('the base URL keeps its path; absolute URLs are used as they are', async () => {
    const api = new HttpClient({ baseUrl: `${base}/v1` });

    await api.get('/x', { throwOnStatus: false });
    await api.get(`${base}/user`);
    expect(seen.map((s) => s.path)).toEqual(['/v1/x', '/user']);
  });

  test('an empty path requests the base URL itself, with no trailing slash', async () => {
    const api = new HttpClient({ baseUrl: `${base}/v1` });

    await api.get('', { throwOnStatus: false });
    await api.get('?a=1', { throwOnStatus: false });
    expect(seen.map((s) => s.path)).toEqual(['/v1', '/v1']);
  });

  test('a relative URL without a base URL is a TypeError', async () => {
    expect(await rejection(new HttpClient().get('/user'))).toBeInstanceOf(TypeError);
  });

  test('query: merged by key (client, URL, request), arrays repeat, null removes', async () => {
    const http = client({ query: { key: 'k', page: 1, drop: 'd', a: 'client' } });
    const res = await http.get<{ query: string }>('/echo?a=1&a=2&page=2', {
      query: { tag: ['x', 'y'], skip: undefined, drop: null, n: 2, on: true, page: 3 },
    });

    expect(res.data.query).toBe('?key=k&a=1&a=2&tag=x&tag=y&n=2&on=true&page=3');
  });

  test('named-client query merges by key over the default, as request query does', async () => {
    const named = client({ query: { a: '1', b: '2' } }).extend({ query: { b: '3' } });

    expect((await named.get<{ query: string }>('/echo')).data.query).toBe('?a=1&b=3');
  });

  test('only scheme:// URLs are absolute: `items:batchGet` and `host:port/x` are paths', async () => {
    const api = new HttpClient({ baseUrl: `${base}/v1` });

    await api.get('items:batchGet', { throwOnStatus: false });
    await api.get('localhost:3000/x', { throwOnStatus: false });
    await api.get('/x?q=1#frag', { throwOnStatus: false });
    expect(seen.map((s) => `${s.path}${s.query}`)).toEqual([
      '/v1/items:batchGet',
      '/v1/localhost:3000/x',
      '/v1/x?q=1',
    ]);
  });

  test('only http and https are fetched', async () => {
    const e = await rejection(new HttpClient().get('file:///etc/hosts'));

    expect(e).toBeInstanceOf(TypeError);
    expect((e as Error).message).toContain("only http and https URLs are allowed, got 'file:'");
    expect(() => new HttpClient({ baseUrl: 'file:///etc' })).toThrow(/only http and https/);
  });

  test('a baseUrl with a query or a fragment is refused', () => {
    expect(() => new HttpClient({ baseUrl: `${base}/v1?key=k` })).toThrow(/query or a fragment/);
    expect(() => new HttpClient({ baseUrl: `${base}/v1#x` })).toThrow(/query or a fragment/);
  });

  test('headers: request headers over client defaults, undefined removes one', async () => {
    await client({ headers: { 'x-a': '1', 'x-b': '2' } }).get('/echo', {
      headers: { 'x-b': '3', 'x-a': undefined },
    });

    expect(seen[0]!.headers.get('x-a')).toBeNull();
    expect(seen[0]!.headers.get('x-b')).toBe('3');
  });

  test('json bodies get a JSON content type; raw bodies are sent as they are', async () => {
    const http = client();
    const json = await http.post<{ body: string; contentType: string }>('/echo', {
      json: { amount: 5 },
    });

    expect(JSON.parse(json.data.body)).toEqual({ amount: 5 });
    expect(json.data.contentType).toBe('application/json');

    const form = await http.put<{ body: string; contentType: string }>('/echo', {
      body: new URLSearchParams({ a: '1' }),
    });

    expect(form.data.body).toBe('a=1');
    expect(form.data.contentType).toContain('application/x-www-form-urlencoded');

    const patched = await http.patch<{ method: string }>('/echo', { json: [] });
    const deleted = await http.delete<{ method: string }>('/echo');
    const other = await http.request<{ method: string }>('OPTIONS', '/echo');

    expect([patched.data.method, deleted.data.method, other.data.method]).toEqual([
      'PATCH',
      'DELETE',
      'OPTIONS',
    ]);
  });

  test('json and body together, or a body on GET, are TypeErrors', async () => {
    const http = client();

    expect(await rejection(http.post('/echo', { json: 1, body: 'x' }))).toBeInstanceOf(TypeError);
    expect(await rejection(http.get('/echo', { body: 'x' }))).toBeInstanceOf(TypeError);
  });

  test('response types: auto text, empty 204, HEAD, bytes and stream', async () => {
    const http = client();

    expect((await http.get('/text')).data).toBe('plain words');
    expect((await http.get('/empty')).data).toBeUndefined();
    expect((await http.head('/user')).data).toBeUndefined();

    const bytes = await http.get('/text', { responseType: 'bytes' });

    expect(new TextDecoder().decode(bytes.data as Uint8Array)).toBe('plain words');

    const stream = await http.get('/user', { responseType: 'stream' });

    expect(await new Response(stream.data as ReadableStream).json()).toEqual({
      id: 1,
      name: 'Ada',
    });
  });

  test("responseType 'json' sends accept: application/json", async () => {
    await client().get('/echo', { responseType: 'json' });
    expect(seen[0]!.headers.get('accept')).toBe('application/json');
  });
});

describe('options', () => {
  test('bad options fail when the client is made', () => {
    expect(() => new HttpClient({ baseUrl: 'not a url' })).toThrow(/baseUrl/);
    expect(() => new HttpClient({ timeout: '5 parsecs' as '5s' })).toThrow(/timeout/);
    expect(() => new HttpClient({ retry: { attempts: 0 } })).toThrow(/attempts/);
  });
});
