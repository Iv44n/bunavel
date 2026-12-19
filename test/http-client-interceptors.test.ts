import { beforeEach, describe, expect, test } from 'bun:test';
import { HttpClient, type HttpClientInterceptor } from 'bunavel/http-client';
import { base, rejection, resetServer, seen } from './fixtures/http-client-server';

beforeEach(resetServer);

const client = (options: ConstructorParameters<typeof HttpClient>[0] = {}) =>
  new HttpClient({ baseUrl: base, ...options });

describe('interceptors', () => {
  test('onRequest changes each attempt; onResponse can replace the response', async () => {
    const order: string[] = [];
    const auth: HttpClientInterceptor = {
      onRequest: async (req) => {
        order.push(`auth ${req.attempt}`);
        req.headers.set('authorization', 'Bearer t');
      },
    };
    const log: HttpClientInterceptor = {
      onRequest: (req) => void order.push(`log ${req.method} ${req.url.pathname}`),
      onResponse: (res) => {
        order.push(`res ${res.status}`);

        return res.status === 404 ? Response.json({ replaced: true }) : undefined;
      },
    };
    const http = client({ interceptors: [auth, log] });
    const res = await http.get<{ auth: string }>('/echo');

    expect(res.data.auth).toBe('Bearer t');
    expect((await http.get('/missing')).data).toEqual({ replaced: true });
    expect(order).toEqual([
      'auth 1',
      'log GET /echo',
      'res 200',
      'auth 1',
      'log GET /missing',
      'res 404',
    ]);
  });

  test('onError runs once with the final error; a throwing onRequest fails the request', async () => {
    const errors: unknown[] = [];
    const http = client({ interceptors: [{ onError: (e) => void errors.push(e) }] });
    const e = await rejection(http.get('/missing'));

    expect(errors).toEqual([e]);

    const boom = new Error('no token');
    const failing = client({
      interceptors: [
        {
          onRequest: () => {
            throw boom;
          },
        },
      ],
    });

    expect(await rejection(failing.get('/user'))).toBe(boom);
    expect(seen.filter((s) => s.path === '/user')).toHaveLength(0);
  });

  test('extend() merges headers and adds interceptors', async () => {
    const seenBy: string[] = [];
    const parent = client({
      headers: { authorization: 'Bearer parent' },
      interceptors: [{ onRequest: () => void seenBy.push('parent') }],
    });
    const tenant = parent.extend({
      headers: { 'x-tenant': 't1' },
      interceptors: [{ onRequest: () => void seenBy.push('child') }],
    });
    const res = await tenant.get<{ auth: string; tenant: string }>('/echo');

    expect(res.data).toMatchObject({ auth: 'Bearer parent', tenant: 't1' });
    expect(seenBy).toEqual(['parent', 'child']);
  });

  test('an onError that throws neither replaces the error nor skips the others', async () => {
    const later: unknown[] = [];
    const http = client({
      interceptors: [
        {
          onError: () => {
            throw new Error('logger down');
          },
        },
        { onError: (e) => void later.push(e) },
      ],
    });
    const e = await rejection(http.get('/missing'));

    expect((e as { status: number }).status).toBe(404);
    expect(later).toEqual([e]);
  });

  test('a throwing onResponse releases the unread body', async () => {
    let cancelled = false;
    const body = new ReadableStream({ cancel: () => void (cancelled = true) });
    const http = new HttpClient({
      baseUrl: base,
      transport: async () => new Response(body),
      interceptors: [
        {
          onResponse: () => {
            throw new Error('rejected');
          },
        },
      ],
    });

    expect(await rejection(http.get('/x'))).toBeInstanceOf(Error);
    expect(cancelled).toBe(true);
  });
});
