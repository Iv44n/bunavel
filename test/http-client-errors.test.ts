import { beforeEach, describe, expect, test } from 'bun:test';
import { z } from 'zod';
import {
  HttpClient,
  HttpClientError,
  HttpNetworkError,
  HttpParseError,
  HttpResponseValidationError,
  HttpStatusError,
  HttpTimeoutError,
  isHttpClientError,
} from 'bunavel/http-client';
import {
  aborted,
  base,
  closedPort,
  rejection,
  resetServer,
  seen,
  waitFor,
} from './fixtures/http-client-server';

beforeEach(resetServer);

const client = (options: ConstructorParameters<typeof HttpClient>[0] = {}) =>
  new HttpClient({ baseUrl: base, ...options });

describe('errors', () => {
  test('a non-2xx status throws HttpStatusError with the body read', async () => {
    const error = await rejection(client().get('/missing?token=secret'));

    expect(error).toBeInstanceOf(HttpStatusError);
    expect(error).toBeInstanceOf(HttpClientError);

    const e = error as HttpStatusError;

    expect(e.code).toBe('HTTP_STATUS');
    expect(e.status).toBe(404);
    expect(e.body).toEqual({ error: 'not_found' });
    expect(e.method).toBe('GET');
    expect(e.url).toBe(`${base}/missing?token=secret`);
    // The message leaves out the query.
    expect(e.message).toBe(`GET ${base}/missing answered 404 Not Found`);
    expect(e.response.status).toBe(404);
    expect(isHttpClientError(e, 'HTTP_STATUS')).toBe(true);
  });

  test('throwOnStatus: false returns the response; a predicate picks statuses', async () => {
    const res = await client({ throwOnStatus: false }).get('/missing');

    expect(res.status).toBe(404);
    expect(res.ok).toBe(false);
    expect(res.data).toEqual({ error: 'not_found' });

    const only5xx = client({ throwOnStatus: (s) => s >= 500 });

    expect((await only5xx.get('/missing')).status).toBe(404);
    expect(await rejection(only5xx.get('/always-503'))).toBeInstanceOf(HttpStatusError);
  });

  test('credentials in the URL are left out of errors', async () => {
    const e = (await rejection(
      new HttpClient().get(`${base.replace('http://', 'http://user:pw@')}/missing`),
    )) as HttpStatusError;

    expect(e.url).not.toContain('pw');
  });

  test('a refused connection is an HttpNetworkError with the socket code', async () => {
    const port = await closedPort();
    const e = (await rejection(
      new HttpClient().get(`http://127.0.0.1:${port}/`),
    )) as HttpNetworkError;

    expect(e).toBeInstanceOf(HttpNetworkError);
    expect(e.code).toBe('NETWORK');
    expect(e.systemCode).toBe('ECONNREFUSED');
    expect(e.cause).toBeDefined();
  });

  test('bad JSON is an HttpParseError', async () => {
    const e = await rejection(client().get('/bad-json'));

    expect(e).toBeInstanceOf(HttpParseError);
    expect((e as HttpParseError).status).toBe(200);
  });

  test('the timeout throws HttpTimeoutError and aborts the upstream request', async () => {
    const started = performance.now();
    const e = (await rejection(
      client({ timeout: 50 }).get('/slow', { query: { ms: 2000 } }),
    )) as HttpTimeoutError;

    expect(e).toBeInstanceOf(HttpTimeoutError);
    expect(e.code).toBe('TIMEOUT');
    expect(e.timeoutMs).toBe(50);
    expect(performance.now() - started).toBeLessThan(1000);
    await waitFor(() => aborted.has('/slow'), 'the upstream to see the abort');
  });

  test('the timeout covers reading the body', async () => {
    const started = performance.now();
    const e = await rejection(client({ timeout: 250 }).get('/drip'));

    expect(e).toBeInstanceOf(HttpTimeoutError);
    expect(performance.now() - started).toBeLessThan(1000);
  });

  test("a request's timeout overrides the client's; false turns it off", async () => {
    const http = client({ timeout: 20 });

    expect((await http.get('/slow', { query: { ms: 60 }, timeout: false })).data).toEqual({
      slow: true,
    });
    expect(await rejection(http.get('/slow', { query: { ms: 60 } }))).toBeInstanceOf(
      HttpTimeoutError,
    );
  });

  test("the caller's abort is thrown as its reason, not wrapped", async () => {
    const controller = new AbortController();
    const reason = new Error('caller gave up');
    const pending = client().get('/slow', { query: { ms: 2000 }, signal: controller.signal });

    setTimeout(() => controller.abort(reason), 20);
    expect(await rejection(pending)).toBe(reason);
  });

  test('an already aborted signal sends nothing', async () => {
    const reason = new Error('before');

    expect(await rejection(client().get('/user', { signal: AbortSignal.abort(reason) }))).toBe(
      reason,
    );
    expect(seen).toHaveLength(0);
  });
});

describe('schemas', () => {
  const User = z.object({ id: z.number(), name: z.string() });

  test("data is the schema's output", async () => {
    const res = await client().get('/user', { schema: User.transform((u) => u.name) });
    const name: string = res.data;

    expect(name).toBe('Ada');
  });

  test('data the schema rejects throws HttpResponseValidationError with the issues', async () => {
    const e = (await rejection(
      client().get('/user', { schema: z.object({ id: z.string() }) }),
    )) as HttpResponseValidationError;

    expect(e).toBeInstanceOf(HttpResponseValidationError);
    expect(e.code).toBe('VALIDATION');
    expect(e.issues[0]!.path).toEqual(['id']);
    expect(e.data).toEqual({ id: 1, name: 'Ada' });
    expect(e.message).toContain('at id');
  });
});

describe('streams and error bodies', () => {
  test("responseType 'stream': a timeout while reading is an HttpTimeoutError", async () => {
    const res = await client({ timeout: 250 }).get('/drip', { responseType: 'stream' });
    const e = await rejection(new Response(res.data as ReadableStream).text());

    expect(e).toBeInstanceOf(HttpTimeoutError);
  });

  test("responseType 'stream': the caller's abort surfaces as its reason", async () => {
    const controller = new AbortController();
    const reason = new Error('stop reading');
    const res = await client({ timeout: false }).get('/drip', {
      responseType: 'stream',
      signal: controller.signal,
    });

    setTimeout(() => controller.abort(reason), 150);
    expect(await rejection(new Response(res.data as ReadableStream).text())).toBe(reason);
  });

  test('HttpResponse.url leaves out credentials', async () => {
    const res = await new HttpClient().get(`${base.replace('http://', 'http://user:pw@')}/user`);

    expect(res.url).toBe(`${base}/user`);
  });

  test('an error body that claims JSON but is not keeps its text', async () => {
    const e = (await rejection(client().get('/bad-json-500'))) as HttpStatusError;

    expect(e).toBeInstanceOf(HttpStatusError);
    expect(e.body).toBe('<html>upstream exploded</html>');
  });

  test('throwOnStatus: false reads a non-2xx body the same way, retried or not', async () => {
    const once = await client({ throwOnStatus: false }).get('/bad-json-500');
    const retried = await client({
      throwOnStatus: false,
      retry: { attempts: 2, backoff: { delay: 1 } },
    }).get('/bad-json-500');

    expect(once.data).toBe('<html>upstream exploded</html>');
    expect(retried.data).toBe('<html>upstream exploded</html>');
    expect(retried.attempts).toBe(2);
  });
});
