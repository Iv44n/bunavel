import { afterEach, describe, expect, test } from 'bun:test';
import { MemoryIdempotencyStore } from 'bunavel/idempotency';
import { cleanup, make, post, slowStore, t } from './fixtures/idempotency-app';

afterEach(cleanup);

describe('idempotency: failures, retries and what is stored', () => {
  test('a thrown error releases the key, so a retry runs', async () => {
    const app = await make();

    app.onUnhandledError = () => {};

    expect((await post(app, '/pay/fail', 'f')).status).toBe(500);
    const retry = await post(app, '/pay/fail', 'f');

    expect(retry.status).toBe(200);
    expect(await retry.json()).toEqual({ run: 2 });
    expect((await post(app, '/pay/fail', 'f')).headers.get('idempotent-replayed')).toBe('true');
  });

  test('a 5xx response releases the key', async () => {
    const app = await make();

    expect((await post(app, '/pay/five', 'k')).status).toBe(503);
    const retry = await post(app, '/pay/five', 'k');

    expect(retry.status).toBe(200);
    expect(retry.headers.get('idempotent-replayed')).toBeNull();
  });

  test('a thrown 4xx is stored and replayed; storeClientErrors: false releases it', async () => {
    const app = await make();
    const first = await post(app, '/pay/refused', 'c');

    expect(first.status).toBe(422);
    const again = await post(app, '/pay/refused', 'c');

    expect(again.status).toBe(422);
    expect(again.headers.get('idempotent-replayed')).toBe('true');
    expect(await again.json()).toEqual({ statusCode: 422, message: 'refused 1' });

    const off = await make({ storeClientErrors: false });

    t.runs = 0;
    await post(off, '/pay/bad', 'b');
    const retry = await post(off, '/pay/bad', 'b');

    expect(retry.headers.get('idempotent-replayed')).toBeNull();
    expect(t.runs).toBe(2);
  });

  test('a failed validation releases the key: the corrected request runs', async () => {
    const app = await make({ fingerprint: false });

    expect((await post(app, '/pay/invalid', 'v', { amount: 'one' })).status).toBe(400);
    const fixed = await post(app, '/pay/invalid', 'v', { amount: 1 });

    expect(fixed.status).toBe(200);
    expect(await fixed.json()).toEqual({ run: 1, amount: 1 });
  });

  test('streams are not cached: the key is released', async () => {
    const app = await make();

    expect(await (await post(app, '/pay/stream', 's')).text()).toBe('run 1');
    expect(await (await post(app, '/pay/stream', 's')).text()).toBe('run 2');
  });

  test('a body over maxBodySize is sent but not stored', async () => {
    const app = await make();
    const first = await post(app, '/pay/big', 'b');

    expect((await first.text()).length).toBe(4096);
    const again = await post(app, '/pay/big', 'b');

    expect(again.headers.get('idempotent-replayed')).toBeNull();
    expect((await again.text()).length).toBe(4096);
    expect(t.runs).toBe(2);
  });

  test('expired keys run again', async () => {
    const app = await make({ ttl: 30 });

    await post(app, '/pay', 'ttl');
    await Bun.sleep(50);
    expect((await post(app, '/pay', 'ttl')).headers.get('idempotent-replayed')).toBeNull();
    expect(t.runs).toBe(2);
  });

  test('a crashed claim frees itself after lockTimeout', async () => {
    const store = new MemoryIdempotencyStore();
    const app = await make({ store, lockTimeout: 30 });
    // Someone claimed the key and vanished.
    const crashed = await store.claim('ghost', 'x', 30);

    expect(crashed.claimed).toBe(true);
    await Bun.sleep(40);
    expect((await store.claim('ghost', 'y', 30)).claimed).toBe(true);
    void app;
  });

  for (const code of [408, 409, 423, 425, 429])
    test(`a retryable ${code} releases the key`, async () => {
      const app = await make();

      expect((await post(app, `/pay/status/${code}`, 'r')).status).toBe(code);
      const retry = await post(app, `/pay/status/${code}`, 'r');

      expect(retry.status).toBe(200);
      expect(retry.headers.get('idempotent-replayed')).toBeNull();
    });

  test('retryableStatuses is configurable', async () => {
    const app = await make({ retryableStatuses: [] });

    await post(app, '/pay/status/429', 'r');
    const again = await post(app, '/pay/status/429', 'r');

    expect(again.status).toBe(429);
    expect(again.headers.get('idempotent-replayed')).toBe('true');
  });

  for (const [order, path] of [
    ['inner', '/pay/slow'],
    ['inner, a lazy thenable', '/pay/slow-lazy'],
    ['outer', '/pay/slow-outer'],
  ] as const)
    test(`a timeout (${order}): held while the handler runs, then "completed, result unavailable"`, async () => {
      const app = await make();

      expect((await post(app, path, 's')).status).toBe(503);
      // Still running: a retry is a 409, not a second run alongside it.
      expect((await post(app, path, 's')).status).toBe(409);
      await Bun.sleep(150);
      expect(t.runs).toBe(1);
      // It ran to completion; its result went through no interceptor or filter, so it is
      // never replayed, and the operation isn't run again either.
      const later = await post(app, path, 's');

      expect(later.status).toBe(409);
      expect(later.headers.get('idempotent-replayed')).toBe('true');
      expect(await later.json()).toMatchObject({
        type: 'urn:bunavel:idempotency:result-unavailable',
        title:
          "The original request completed after its response was abandoned; its result isn't available",
      });
      expect(t.runs).toBe(1);
    });

  test('a timeout whose handler then fails frees the key: the retry runs again', async () => {
    const app = await make();

    app.onUnhandledError = () => {};

    expect((await post(app, '/pay/slow-fail', 'f')).status).toBe(503);
    await Bun.sleep(150);
    expect((await post(app, '/pay/slow-fail', 'f')).status).toBe(503);
    await Bun.sleep(150);
    expect(t.runs).toBe(2);
  });

  for (const [order, path] of [
    ['inner', '/pay/linger'],
    ['outer', '/pay/linger-outer'],
  ] as const)
    test(`a handler that outlives maxHeldWork stops holding its key (${order} timeout)`, async () => {
      const events: string[] = [];
      const app = await make({
        lockTimeout: 60,
        maxHeldWork: 100,
        onEvent: (e) => events.push(e.type),
      });

      expect((await post(app, path, 'h')).status).toBe(503);
      expect((await post(app, path, 'h')).status).toBe(409);
      await Bun.sleep(250);
      expect(events).toContain('abandoned');
      // The lock expired: the key can be claimed again.
      expect((await post(app, path, 'h')).status).toBe(503);
    });

  test("a handler's own TimeoutError is a failure, not an abort", async () => {
    const app = await make();

    app.onUnhandledError = () => {};

    expect((await post(app, '/pay/own-timeout', 'o')).status).toBe(500);
    expect((await post(app, '/pay/own-timeout', 'o')).status).toBe(500);
    expect(t.runs).toBe(2);
  });

  test('a release on a failure is awaited: an immediate retry on a slow store runs', async () => {
    const app = await make({ store: slowStore() });

    app.onUnhandledError = () => {};

    expect((await post(app, '/pay/fail', 'f')).status).toBe(500);
    expect((await post(app, '/pay/fail', 'f')).status).toBe(200);
    // An outer retry interceptor's second attempt claims at once too.
    t.runs = 0;
    expect(await (await post(app, '/pay/flaky', 'x')).json()).toEqual({ run: 2 });
  });

  test('retry attempts reuse the fingerprint (the body is read once)', async () => {
    const app = await make();
    const send = () =>
      app.handle('/pay/flaky-text', {
        method: 'POST',
        headers: { 'idempotency-key': 'b', 'content-type': 'text/plain' },
        body: 'hello',
      });

    expect(await (await send()).json()).toEqual({ run: 2, body: 'hello' });
    expect((await send()).headers.get('idempotent-replayed')).toBe('true');
  });

  test('an outer retry claims again; its success is stored', async () => {
    for (const path of ['/pay/flaky', '/pay/flaky-inner']) {
      t.runs = 0;
      const events: string[] = [];
      const app = await make({ onEvent: (e) => events.push(e.type) });

      app.onUnhandledError = () => {};

      const first = await post(app, path, 'f');

      expect(first.status).toBe(200);
      expect(await first.json()).toEqual({ run: 2 });
      const again = await post(app, path, 'f');

      expect(again.headers.get('idempotent-replayed')).toBe('true');
      expect(t.runs).toBe(2);
      expect(events).toContain('stored');
    }
  });

  test('a body the handler encoded itself keeps its encoding (and status text) on replay', async () => {
    const app = await make({}, (a) => a.useCompression({ threshold: 0 }));
    const headers = { 'accept-encoding': 'br' };
    const first = await post(app, '/pay/gzipped', 'g', {}, headers);

    expect(first.headers.get('content-encoding')).toBe('gzip');
    const again = await post(app, '/pay/gzipped', 'g', {}, headers);

    expect(again.headers.get('idempotent-replayed')).toBe('true');
    expect(again.headers.get('content-encoding')).toBe('gzip');
    expect(again.status).toBe(201);
    expect(again.statusText).toBe('Made It');
    const text = new TextDecoder().decode(
      Bun.gunzipSync(new Uint8Array(await again.arrayBuffer())),
    );

    expect(text).toBe('hello hello hello');
  });

  test('a lost claim and a failed renewal are reported', async () => {
    const store = new MemoryIdempotencyStore();
    const events: string[] = [];
    const app = await make({ store, lockTimeout: 30, onEvent: (e) => events.push(e.type) });

    t.gate = new Promise((r) => setTimeout(r, 80));
    const res = post(app, '/pay', 'lost');

    await Bun.sleep(5);
    // The claim vanishes under the running request (a store flush, an expiry).
    (store as unknown as { pending: Map<string, unknown> }).pending.clear();
    await res;
    expect(events).toContain('lost');
  });
});
