import { beforeEach, describe, expect, test } from 'bun:test';
import {
  HttpClient,
  HttpNetworkError,
  HttpStatusError,
  HttpTimeoutError,
  type HttpRetryOptions,
} from 'bunavel/http-client';
import { parseRetryAfter } from '../packages/http-client/src/utils/parse-retry-after';
import {
  base,
  closedPort,
  hits,
  rejection,
  resetServer,
  seen,
} from './fixtures/http-client-server';

beforeEach(resetServer);

const fast: HttpRetryOptions = { attempts: 3, backoff: { delay: 5, jitter: 'none' } };
const client = (retry: HttpRetryOptions | number | boolean = fast) =>
  new HttpClient({ baseUrl: base, retry });

describe('retries', () => {
  test('off by default: one attempt', async () => {
    const e = (await rejection(new HttpClient({ baseUrl: base }).get('/flaky'))) as HttpStatusError;

    expect(e.status).toBe(503);
    expect(e.attempts).toBe(1);
    expect(hits.get('/flaky')).toBe(1);
  });

  test('a retryable status is retried until it succeeds', async () => {
    const res = await client().get<{ hits: number }>('/flaky', { query: { ok: 3 } });

    expect(res.data.hits).toBe(3);
    expect(res.attempts).toBe(3);
  });

  test('the last failure is thrown once the attempts run out, with the count', async () => {
    const e = (await rejection(client().get('/always-503'))) as HttpStatusError;

    expect(e).toBeInstanceOf(HttpStatusError);
    expect(e.attempts).toBe(3);
    expect(hits.get('/always-503')).toBe(3);
  });

  test('a status outside the list is not retried', async () => {
    await rejection(client().get('/missing'));
    expect(hits.get('/missing')).toBe(1);
  });

  test('POST is not retried unless the request says it is idempotent', async () => {
    await rejection(client().post('/always-503'));
    expect(hits.get('/always-503')).toBe(1);

    resetServer();
    await rejection(client().post('/always-503', { idempotent: true }));
    expect(hits.get('/always-503')).toBe(3);
  });

  test('`methods` widens what is retried', async () => {
    await rejection(client({ ...fast, methods: ['POST'] }).post('/always-503'));
    expect(hits.get('/always-503')).toBe(3);
  });

  test('a stream body is sent once', async () => {
    const body = new ReadableStream({
      start(c) {
        c.enqueue(new TextEncoder().encode('x'));
        c.close();
      },
    });

    await rejection(client().put('/always-503', { body }));
    expect(hits.get('/always-503')).toBe(1);
  });

  test('Retry-After is the wait, in place of the backoff', async () => {
    const started = performance.now();
    const res = await client({ attempts: 2, backoff: { delay: 1 } }).get<{ hits: number }>(
      '/limited',
      { query: { after: 1 } },
    );

    expect(res.data.hits).toBe(2);
    expect(performance.now() - started).toBeGreaterThanOrEqual(950);
  });

  test('a Retry-After longer than maxRetryAfter ends the retries', async () => {
    const e = (await rejection(
      client({ ...fast, maxRetryAfter: '1s' }).get('/limited', { query: { after: 120 } }),
    )) as HttpStatusError;

    expect(e.status).toBe(429);
    expect(e.headers.get('retry-after')).toBe('120');
    expect(hits.get('/limited')).toBe(1);
  });

  test('network errors and timeouts are retried', async () => {
    const port = await closedPort();
    const net = (await rejection(
      new HttpClient({ retry: fast }).get(`http://127.0.0.1:${port}/`),
    )) as HttpNetworkError;

    expect(net).toBeInstanceOf(HttpNetworkError);
    expect(net.attempts).toBe(3);

    const slow = (await rejection(
      new HttpClient({ baseUrl: base, retry: fast, timeout: 20 }).get('/slow', {
        query: { ms: 500 },
      }),
    )) as HttpTimeoutError;

    expect(slow).toBeInstanceOf(HttpTimeoutError);
    expect(slow.attempts).toBe(3);
    expect(hits.get('/slow')).toBe(3);
  });

  test('retryIf decides in place of the default checks', async () => {
    const calls: [string, number][] = [];

    const retryIf = (e: { code: string }, attempt: number) => {
      calls.push([e.code, attempt]);

      return false;
    };

    await rejection(client({ ...fast, retryIf }).get('/always-503'));
    expect(calls).toEqual([['HTTP_STATUS', 1]]);
    expect(hits.get('/always-503')).toBe(1);
  });

  test('with throwOnStatus: false, the last response is returned', async () => {
    const res = await new HttpClient({ baseUrl: base, retry: fast, throwOnStatus: false }).get(
      '/always-503',
    );

    expect(res.status).toBe(503);
    expect(res.data).toBe('down');
    expect(res.attempts).toBe(3);
  });

  test('a retryable response that succeeds after a retry under throwOnStatus: false', async () => {
    const res = await new HttpClient({ baseUrl: base, retry: fast, throwOnStatus: false }).get<{
      hits: number;
    }>('/flaky', { query: { ok: 2 } });

    expect(res.data.hits).toBe(2);
  });

  test("an abort during the backoff stops at once with the caller's reason", async () => {
    const controller = new AbortController();
    const reason = new Error('stop');
    const http = client({ attempts: 5, backoff: { delay: 5_000, jitter: 'none' } });
    const started = performance.now();
    const pending = http.get('/always-503', { signal: controller.signal });

    setTimeout(() => controller.abort(reason), 50);
    expect(await rejection(pending)).toBe(reason);
    expect(performance.now() - started).toBeLessThan(1000);
    expect(hits.get('/always-503')).toBe(1);
  });

  test('retry: true is three attempts; a number is that many', async () => {
    await rejection(client(2).get('/always-503'));
    expect(hits.get('/always-503')).toBe(2);
  });
});

describe('single-use bodies', () => {
  async function* words() {
    yield 'hello ';
    yield 'world';
  }

  test('an async iterable body is sent once, never re-sent empty', async () => {
    const e = (await rejection(client().put('/body-echo', { body: words() }))) as HttpStatusError;

    expect(e.status).toBe(503);
    expect(hits.get('/body-echo')).toBe(1);
    expect(seen.map((s) => s.body)).toEqual(['hello world']);
  });

  test('a body factory is called per attempt, so it is retried whole', async () => {
    const res = await client().put('/body-echo', { body: words });

    expect(res.data).toBe('hello world');
    expect(seen.map((s) => s.body)).toEqual(['hello world', 'hello world']);
  });

  test('a stream an interceptor sets stops the retries', async () => {
    const stream = new ReadableStream({
      start(c) {
        c.enqueue(new TextEncoder().encode('signed'));
        c.close();
      },
    });
    const http = new HttpClient({
      baseUrl: base,
      retry: fast,
      interceptors: [{ onRequest: (req) => void (req.body = stream) }],
    });

    await rejection(http.put('/body-echo', { body: 'x' }));
    expect(seen.map((s) => s.body)).toEqual(['signed']);
  });
});

describe('errors that are not the request', () => {
  test("an interceptor's HttpClientError is not retried, and keeps its own attempts", async () => {
    const nested = new HttpClient({ baseUrl: base, retry: { attempts: 2, backoff: { delay: 1 } } });
    const http = new HttpClient({
      baseUrl: base,
      retry: fast,
      interceptors: [{ onRequest: async () => void (await nested.get('/always-503')) }],
    });
    const e = (await rejection(http.get('/user'))) as HttpStatusError;

    expect(e).toBeInstanceOf(HttpStatusError);
    expect(e.attempts).toBe(2);
    // The nested request's two attempts only: the outer request never retried.
    expect(hits.get('/always-503')).toBe(2);
    expect(hits.get('/user')).toBeUndefined();
  });

  test('a retryIf that throws fails the request through onError', async () => {
    const boom = new Error('retryIf bug');
    const seenByOnError: unknown[] = [];
    const http = new HttpClient({
      baseUrl: base,
      retry: {
        ...fast,
        retryIf: () => {
          throw boom;
        },
      },
      interceptors: [{ onError: (e) => void seenByOnError.push(e) }],
    });

    expect(await rejection(http.get('/always-503'))).toBe(boom);
    expect(seenByOnError).toEqual([boom]);
  });
});

describe('parseRetryAfter', () => {
  const now = Date.parse('Wed, 21 Oct 2015 07:28:00 GMT');

  test('digits are seconds; the three HTTP-date shapes are dates', () => {
    expect(parseRetryAfter('120', now)).toBe(120_000);
    expect(parseRetryAfter('Wed, 21 Oct 2015 07:28:30 GMT', now)).toBe(30_000);
    expect(parseRetryAfter('Wednesday, 21-Oct-15 07:28:30 GMT', now)).toBe(30_000);
    expect(parseRetryAfter('Wed Oct 21 07:28:30 2015', now)).toBe(30_000);
    expect(parseRetryAfter('Wed, 21 Oct 2015 07:00:00 GMT', now)).toBe(0);
  });

  test('anything else is ignored', () => {
    for (const value of ['1.5', '-5', '', 'soon', '2015-10-21', '1e3'])
      expect(parseRetryAfter(value, now)).toBeUndefined();

    expect(parseRetryAfter(null, now)).toBeUndefined();
  });
});
