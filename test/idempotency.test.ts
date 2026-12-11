import { afterEach, describe, expect, test } from 'bun:test';
import { subscribe, unsubscribe } from 'node:diagnostics_channel';
import {
  IdempotencyInterceptor,
  IdempotencyModule,
  Idempotent,
  MemoryIdempotencyStore,
  parseKey,
  type IdempotencyEvent,
} from 'bunavel/idempotency';
import { cleanup, make, post, t } from './fixtures/idempotency-app';

afterEach(cleanup);

describe('idempotency keys', () => {
  test('the first request runs; a repeat replays status, headers and body', async () => {
    const app = await make();
    const first = await post(app, '/pay', 'k1');

    expect(first.status).toBe(201);
    expect(first.headers.get('idempotent-replayed')).toBeNull();
    expect(first.headers.get('set-cookie')).toContain('seen=1');
    const body = await first.json();

    expect(body).toEqual({ run: 1, body: { amount: 1 } });

    const again = await post(app, '/pay', 'k1');

    expect(again.status).toBe(201);
    expect(again.headers.get('idempotent-replayed')).toBe('true');
    expect(again.headers.get('location')).toBe('/pay/1');
    expect(again.headers.get('content-type')).toContain('application/json');
    // Only selected headers are stored: never Set-Cookie, nor custom ones not asked for.
    expect(again.headers.get('set-cookie')).toBeNull();
    expect(again.headers.get('x-run')).toBeNull();
    expect(await again.json()).toEqual(body);
    expect(t.runs).toBe(1);
  });

  test('extra headers are stored when asked for', async () => {
    const app = await make({ headers: ['x-run'] });

    await post(app, '/pay', 'k');
    const again = await post(app, '/pay', 'k');

    expect(again.headers.get('x-run')).toBe('1');
  });

  test('a key reused with another body answers 422 problem+json', async () => {
    const app = await make();

    await post(app, '/pay', 'k1', { amount: 1 });
    const res = await post(app, '/pay', 'k1', { amount: 2 });

    expect(res.status).toBe(422);
    expect(res.headers.get('content-type')).toBe('application/problem+json');
    expect(await res.json()).toMatchObject({
      type: 'about:blank',
      title: 'Idempotency-Key is already used',
      status: 422,
    });
    expect(t.runs).toBe(1);
  });

  test('the fingerprint ignores JSON key order; a key belongs to one route', async () => {
    const app = await make();

    await post(app, '/pay', 'k', { a: 1, b: { c: 2, d: 3 } });
    const same = await post(app, '/pay', 'k', { b: { d: 3, c: 2 }, a: 1 });

    expect(same.headers.get('idempotent-replayed')).toBe('true');
    const other = await post(app, '/pay/scoped', 'k', { a: 1, b: { c: 2, d: 3 } });

    // Another route with the same key: a different scope (namespace), so it runs.
    expect(other.status).toBe(200);
    // The same key on another route is another key: it runs, and replays there.
    const elsewhere = await post(app, '/pay/text', 'k', { a: 1, b: { c: 2, d: 3 } });

    expect(elsewhere.status).toBe(200);
    expect(await elsewhere.text()).toBe('plain 3');
  });

  test('fingerprint: false replays whatever the body', async () => {
    const app = await make({ fingerprint: false });

    await post(app, '/pay', 'k', { amount: 1 });
    const res = await post(app, '/pay', 'k', { amount: 2 });

    expect(res.headers.get('idempotent-replayed')).toBe('true');
  });

  test('parallel duplicates: one runs, the rest get 409 while it is in flight', async () => {
    const app = await make();
    let open!: () => void;

    t.gate = new Promise((r) => (open = r));
    const all = Array.from({ length: 10 }, () => post(app, '/pay', 'race'));

    await Bun.sleep(20);
    open();
    const results = await Promise.all(all);
    const statuses = results.map((r) => r.status).sort();

    expect(statuses.filter((s) => s === 201)).toHaveLength(1);
    expect(statuses.filter((s) => s === 409)).toHaveLength(9);
    const conflict = results.find((r) => r.status === 409)!;

    expect(await conflict.json()).toMatchObject({
      title: 'A request is outstanding for this Idempotency-Key',
    });
    expect(t.runs).toBe(1);
    // Done: now it replays.
    expect((await post(app, '/pay', 'race')).headers.get('idempotent-replayed')).toBe('true');
  });

  test('inFlight wait: duplicates wait for the first and replay it', async () => {
    const app = await make();
    let open!: () => void;

    t.gate = new Promise((r) => (open = r));
    const all = Array.from({ length: 5 }, () => post(app, '/pay/wait', 'w'));

    await Bun.sleep(30);
    open();
    const results = await Promise.all(all);

    expect(results.map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
    expect(results.filter((r) => r.headers.get('idempotent-replayed') === 'true')).toHaveLength(4);
    expect(t.runs).toBe(1);
  });

  test('inFlight wait gives up with 409 after the wait', async () => {
    const app = await make({ inFlight: { wait: 30, interval: 5 } });

    t.gate = new Promise(() => {});
    const first = post(app, '/pay', 'slow');

    await Bun.sleep(5);
    const second = await post(app, '/pay', 'slow');

    expect(second.status).toBe(409);
    void first;
  });

  test('a missing key: runs unprotected, or 400 when required', async () => {
    const app = await make();

    expect((await post(app, '/pay', undefined)).status).toBe(201);
    expect((await post(app, '/pay', undefined)).status).toBe(201);
    expect(t.runs).toBe(2);
    const res = await post(app, '/pay/required', undefined);

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ title: 'Idempotency-Key is missing' });
    expect(t.runs).toBe(2);
  });

  test('required module-wide, with a docs link', async () => {
    const app = await make({ required: true, docsUrl: 'https://example.com/idempotency' });
    const res = await post(app, '/pay', undefined);

    expect(res.status).toBe(400);
    expect(res.headers.get('link')).toBe('<https://example.com/idempotency>; rel="describedby"');
    expect(((await res.json()) as { type: string }).type).toBe('https://example.com/idempotency');
  });

  test('an invalid key answers 400', async () => {
    const app = await make();
    const res = await post(app, '/pay', 'x'.repeat(256));

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ title: 'Idempotency-Key is not valid' });
  });

  test('a structured-field string key and the same bare key are one key', async () => {
    const app = await make();

    await post(app, '/pay', '"abc-123"');
    const res = await post(app, '/pay', 'abc-123');

    expect(res.headers.get('idempotent-replayed')).toBe('true');
  });

  test('keys are scoped per user', async () => {
    const app = await make();

    await post(app, '/pay', 'k', { amount: 1 }, { 'x-user': 'alice' });
    const bob = await post(app, '/pay', 'k', { amount: 1 }, { 'x-user': 'bob' });

    expect(bob.headers.get('idempotent-replayed')).toBeNull();
    const alice = await post(app, '/pay', 'k', { amount: 1 }, { 'x-user': 'alice' });

    expect(alice.headers.get('idempotent-replayed')).toBe('true');
    expect(t.runs).toBe(2);
  });

  test('a custom scope (tenant)', async () => {
    const app = await make({ scope: (ctx) => ctx.req.headers.get('x-tenant') });

    await post(app, '/pay', 'k', { amount: 1 }, { 'x-tenant': 't1' });
    const t2 = await post(app, '/pay', 'k', { amount: 1 }, { 'x-tenant': 't2' });

    expect(t2.headers.get('idempotent-replayed')).toBeNull();
  });

  test('compression: stored uncompressed, compressed again on replay per client', async () => {
    const store = new MemoryIdempotencyStore();
    const app = await make({ store, maxBodySize: 1 << 20 }, (a) =>
      a.useCompression({ threshold: 0 }),
    );
    const body = { pad: 'y'.repeat(2000) };
    const first = await post(app, '/pay', 'z', body, { 'accept-encoding': 'gzip' });

    expect(first.headers.get('content-encoding')).toBe('gzip');
    const plain = await post(app, '/pay', 'z', body, { 'accept-encoding': 'identity' });

    expect(plain.headers.get('content-encoding')).toBeNull();
    expect(plain.headers.get('idempotent-replayed')).toBe('true');
    expect(((await plain.json()) as { body: unknown }).body).toEqual(body);
    const br = await post(app, '/pay', 'z', body, { 'accept-encoding': 'br' });

    expect(br.headers.get('content-encoding')).toBe('br');
    expect(br.headers.get('idempotent-replayed')).toBe('true');
    expect(t.runs).toBe(1);
  });

  test('the global interceptor covers POST and PATCH, never GET', async () => {
    const app = await make({}, (a) => a.useGlobalInterceptors(IdempotencyInterceptor));

    await post(app, '/global', 'g');
    expect((await post(app, '/global', 'g')).headers.get('idempotent-replayed')).toBe('true');
    const patch = () =>
      app.handle('/global', { method: 'PATCH', headers: { 'idempotency-key': 'p' } });

    await patch();
    expect((await patch()).headers.get('idempotent-replayed')).toBe('true');
    const get = () => app.handle('/global', { headers: { 'idempotency-key': 'g' } });

    await get();
    await get();
    // With @Idempotent() too, a route is still claimed once.
    await post(app, '/pay', 'once');
    expect((await post(app, '/pay', 'once')).headers.get('idempotent-replayed')).toBe('true');
    expect(t.runs).toBe(5);
  });

  test('events reach onEvent and diagnostics channels', async () => {
    const events: IdempotencyEvent[] = [];
    const channelled: unknown[] = [];
    const listener = (m: unknown) => channelled.push(m);

    subscribe('bunavel:idempotency:replayed', listener);

    try {
      const app = await make({ onEvent: (e) => events.push(e) });

      await post(app, '/pay', 'e');
      await post(app, '/pay', 'e');
      await post(app, '/pay', 'e', { amount: 9 });
      expect(events.map((e) => e.type)).toEqual(['claimed', 'stored', 'replayed', 'mismatch']);
      expect(events[0]).toMatchObject({ key: 'e', scope: '', method: 'POST', route: '/pay' });
      expect(channelled).toHaveLength(1);
    } finally {
      unsubscribe('bunavel:idempotency:replayed', listener);
    }
  });

  test('on a real server: replay, and a changed body is refused', async () => {
    const app = await make();
    const server = await app.listen({ port: 0, hostname: '127.0.0.1' });
    const send = (body: string) =>
      fetch(new URL('/pay', server.url), {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'idempotency-key': 'net' },
        body,
      });

    expect((await send('{"amount":1}')).status).toBe(201);
    const again = await send('{"amount":1}');

    expect(again.headers.get('idempotent-replayed')).toBe('true');
    expect((await send('{"amount":2}')).status).toBe(422);
    expect(t.runs).toBe(1);
  });

  test('options are checked', () => {
    expect(() => IdempotencyModule.forRoot({ ttl: -1 })).toThrow('ttl must be a positive');
    expect(() => IdempotencyModule.forRoot({ headers: ['set-cookie'] })).toThrow('never stored');
    expect(() => IdempotencyModule.forRoot({ header: 'bad header' })).toThrow('header name');
    expect(() => Idempotent({ inFlight: { wait: 0 } })).toThrow('inFlight.wait');
  });

  test('parseKey', () => {
    expect(parseKey('"a\\"b"')).toBe('a"b');
    expect(parseKey('"abc";p=1')).toBe('abc');
    expect(parseKey('"abc')).toBeUndefined();
    expect(parseKey('""')).toBeUndefined();
    expect(parseKey('café')).toBeUndefined();
    expect(parseKey('  k  ')).toBe('k');
  });
});
