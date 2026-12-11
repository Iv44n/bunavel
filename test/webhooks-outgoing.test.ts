import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { Outbox } from 'bunavel/outbox';
import {
  InvalidWebhookEndpointError,
  InvalidWebhookMessageError,
  WebhookDeliveries,
  WebhookEndpointNotFoundError,
  WebhookEndpoints,
  Webhooks,
  WebhooksConfigError,
  WebhooksModule,
  retrySpan,
  type WebhooksModuleOptions,
} from 'bunavel/webhooks';
import { bootWebhooks, type Booted } from './fixtures/webhooks-app';

const scope = { tenant: 'acme' };
const booted: Booted[] = [];

afterEach(async () => {
  while (booted.length) await booted.pop()!.close();
});

async function boot(options: WebhooksModuleOptions = {}) {
  const b = await bootWebhooks(options);

  booted.push(b);
  const endpoints = b.app.get(WebhookEndpoints);
  const webhooks = b.app.get(Webhooks);
  const outbox = b.app.get(Outbox);
  const dispatch = (type: string, data: unknown, tenant = 'acme') =>
    outbox.transaction((tx) => webhooks.dispatch(tx, { type, tenant, data }));

  return { ...b, endpoints, webhooks, deliveries: b.app.get(WebhookDeliveries), dispatch };
}

describe('dispatch', () => {
  test('a rolled-back transaction sends nothing; a committed one is delivered, signed', async () => {
    const t = await boot();
    const { secret } = await t.endpoints.create(scope, {
      url: 'https://hooks.example.com/a',
      eventTypes: ['*'],
    });

    await t.app
      .get(Outbox)
      .transaction(async (tx) => {
        await t.webhooks.dispatch(tx, { type: 'order.shipped', tenant: 'acme', data: { n: 1 } });
        throw new Error('rollback');
      })
      .catch(() => {});
    expect(await t.deliver()).toMatchObject({ claimed: 0 });
    expect(t.fake.sent).toHaveLength(0);

    const { id } = await t.dispatch('order.shipped', { n: 2 });

    expect(await t.deliver()).toMatchObject({ claimed: 1, delivered: 1 });
    const [sent] = t.fake.sent;

    expect(sent!.id).toBe(id);
    expect(sent!.data).toEqual({ n: 2 });
    expect(sent!.type).toBe('order.shipped');
    expect(sent!.headers['user-agent']).toBe('bunavel-webhooks/1');
    expect(sent!.isSignedWith(secret)).toBe(true);
    expect(JSON.parse(sent!.body).timestamp).toMatch(/^\d{4}-\d\d-\d\dT/);
    expect(t.events.map((e) => e.type)).toEqual(['delivered']);
  });

  test('fans out to each enabled endpoint of the tenant subscribed to the type, once', async () => {
    const t = await boot();
    const a = await t.endpoints.create(scope, {
      url: 'https://a.example.com/',
      eventTypes: ['order.shipped'],
    });

    await t.endpoints.create(scope, {
      url: 'https://b.example.com/',
      eventTypes: ['order.cancelled'],
    });
    const c = await t.endpoints.create(scope, { url: 'https://c.example.com/', eventTypes: ['*'] });

    await t.endpoints.create(scope, {
      url: 'https://d.example.com/',
      eventTypes: ['*'],
      enabled: false,
    });
    await t.endpoints.create(
      { tenant: 'other' },
      { url: 'https://e.example.com/', eventTypes: ['*'] },
    );
    await t.dispatch('order.shipped', {});
    await t.deliver();
    expect(t.fake.sent.map((s) => s.url).sort()).toEqual([
      'https://a.example.com/',
      'https://c.example.com/',
    ]);
    const list = await t.deliveries.list(scope);

    expect(list.map((d) => d.endpointId).sort()).toEqual([a.endpoint.id, c.endpoint.id].sort());
    // A second run of the relay or the worker creates and sends nothing new.
    expect(await t.deliver()).toMatchObject({ claimed: 0 });
  });

  test('refuses unknown types, bad tenants and non-JSON data before writing', async () => {
    const t = await boot();
    const outbox = t.app.get(Outbox);

    for (const message of [
      { type: 'order.lost', tenant: 'acme', data: {} },
      { type: 'order.shipped', tenant: '', data: {} },
      { type: 'order.shipped', tenant: 'acme', data: undefined },
      { type: 'order.shipped', tenant: 'acme', data: {}, id: 'has.dot' },
    ])
      await expect(
        outbox.transaction((tx) => t.webhooks.dispatch(tx, message)),
      ).rejects.toBeInstanceOf(InvalidWebhookMessageError);

    await expect(
      t.webhooks.dispatch(t.sql, { type: 'order.shipped', tenant: 'a', data: 1 }),
    ).rejects.toThrow(/transaction/);
  });
});

describe('retries', () => {
  test('the default schedule spans about two days', () => {
    const span = retrySpan({
      attempts: 13,
      delay: 10_000,
      factor: 3,
      maxDelay: 8 * 3_600_000,
      retryIf: undefined,
    });

    expect(span / 3_600_000).toBeGreaterThan(40);
    expect(span / 3_600_000).toBeLessThan(56);
  });

  test('backs off exponentially, honours Retry-After, and the replay reuses the webhook-id', async () => {
    const t = await boot({
      retry: { attempts: 3, backoff: { delay: '10s', factor: 2, maxDelay: '1h' } },
    });

    await t.endpoints.create(scope, { url: 'https://hooks.example.com/', eventTypes: ['*'] });
    t.fake.respondWith(500, { status: 503, headers: { 'retry-after': '120' } }, 500);
    let now = Date.now();
    const clock = spyOn(Date, 'now').mockImplementation(() => now);

    try {
      const { id } = await t.dispatch('order.shipped', {});

      expect(await t.deliver()).toMatchObject({ retried: 1 });
      const first = t.events.at(-1)!;

      expect(first).toMatchObject({ type: 'retry-scheduled', attempt: 1, statusCode: 500 });
      const delay1 = (first as { delayMs: number }).delayMs;

      expect(delay1).toBeGreaterThanOrEqual(8000);
      expect(delay1).toBeLessThanOrEqual(10_000);

      expect(await t.app.get(WebhookDeliveries).stats()).toMatchObject({ pending: 1, due: 0 });
      now += delay1 - 1;
      expect(await t.deliver()).toMatchObject({ claimed: 0 }); // not due yet
      now += 1;
      expect(await t.deliver()).toMatchObject({ retried: 1 });
      const second = t.events.at(-1) as { delayMs: number; statusCode: number };

      expect(second.statusCode).toBe(503);
      expect(second.delayMs).toBe(120_000); // Retry-After beats the 16-20s backoff

      now += 120_000;
      expect(await t.deliver()).toMatchObject({ failed: 1 });
      expect(t.events.at(-1)).toMatchObject({
        type: 'delivery-failed',
        reason: 'exhausted',
        attempt: 3,
      });
      expect(new Set(t.fake.sent.map((s) => s.id))).toEqual(new Set([id]));

      const [delivery] = await t.deliveries.list(scope);
      const detail = await t.deliveries.get(scope, delivery!.id);

      expect(detail.status).toBe('failed');
      expect(detail.attemptLog.map((a) => a.statusCode)).toEqual([500, 503, 500]);
      expect(detail.attemptLog.every((a) => a.durationMs >= 0 && !a.ok)).toBe(true);

      // A replay starts a new round with the same id and body.
      t.fake.respondWith(204);
      expect(await t.deliveries.retry(scope, delivery!.id)).toBe(1);
      expect(await t.deliver()).toMatchObject({ delivered: 1 });
      expect(t.fake.sent.at(-1)!.id).toBe(id);
      expect(t.fake.sent.at(-1)!.body).toBe(t.fake.sent[0]!.body);
      const after = await t.deliveries.get(scope, delivery!.id);

      expect(after).toMatchObject({ status: 'succeeded', attempts: 1 });
      expect(after.attemptLog.map((a) => a.n)).toEqual([1, 2, 3, 4]);
    } finally {
      clock.mockRestore();
    }
  });

  test('a 503 pauses the endpoint: its other deliveries wait too', async () => {
    const t = await boot();

    await t.endpoints.create(scope, { url: 'https://hooks.example.com/', eventTypes: ['*'] });
    t.fake.respondWith({ status: 503, headers: { 'retry-after': '60' } });
    await t.dispatch('order.shipped', { n: 1 });
    await t.deliver();
    await t.dispatch('order.shipped', { n: 2 });
    expect(await t.deliver()).toMatchObject({ claimed: 1, released: 1 });
    expect(t.fake.sent).toHaveLength(1);
  });

  test('retryIf false and NonRetryable fail at once (rejected); 410 Gone disables the endpoint', async () => {
    const t = await boot({
      retry: { retryIf: (res) => res?.status !== 422 },
      worker: { enabled: false, concurrency: 1 },
    });
    const { endpoint } = await t.endpoints.create(scope, {
      url: 'https://hooks.example.com/',
      eventTypes: ['*'],
    });

    t.fake.respondWith(422, 410);
    await t.dispatch('order.shipped', {});
    await t.deliver();
    expect(t.events.at(-1)).toMatchObject({
      type: 'delivery-failed',
      reason: 'rejected',
      statusCode: 422,
    });
    await t.dispatch('order.shipped', {});
    await t.dispatch('order.cancelled', {});
    await t.app.get((await import('bunavel/outbox')).OutboxRelay).runOnce();
    const { WebhookWorker } = await import('bunavel/webhooks');

    // batch of two: the first gets 410, the endpoint is disabled and the other fails with it
    await t.app.get(WebhookWorker).runOnce();
    expect((await t.endpoints.get(scope, endpoint.id)).disabledReason).toBe('gone');
    expect(t.events.filter((e) => e.type === 'endpoint-disabled')).toEqual([
      { type: 'endpoint-disabled', endpointId: endpoint.id, tenant: 'acme', reason: 'gone' },
    ]);
    expect(await t.deliveries.stats(scope)).toMatchObject({ pending: 0, failed: 3 });
  });

  test('an endpoint failing for disableEndpointAfter is disabled; a success resets the clock', async () => {
    const t = await boot({
      disableEndpointAfter: '1h',
      retry: { attempts: 50, backoff: { delay: '10m', factor: 1 } },
    });
    const { endpoint } = await t.endpoints.create(scope, {
      url: 'https://hooks.example.com/',
      eventTypes: ['*'],
    });
    let now = Date.now();
    const clock = spyOn(Date, 'now').mockImplementation(() => now);

    try {
      t.fake.respondWith(500, 500, 204, 500);
      await t.dispatch('order.shipped', {});
      await t.deliver(); // 500: failing since now
      now += 15 * 60_000;
      await t.deliver(); // 500
      expect((await t.endpoints.get(scope, endpoint.id)).failingSince).toBeInstanceOf(Date);
      now += 15 * 60_000;
      await t.deliver(); // 204: healthy again
      expect((await t.endpoints.get(scope, endpoint.id)).failingSince).toBeUndefined();

      t.fake.respondWith(() => 500);
      await t.dispatch('order.shipped', {});
      await t.deliver();

      for (let i = 0; i < 6; i++) {
        now += 12 * 60_000;
        await t.deliver();
      }

      const ep = await t.endpoints.get(scope, endpoint.id);

      expect(ep).toMatchObject({ enabled: false, disabledReason: 'failing' });
      expect(t.events.filter((e) => e.type === 'endpoint-disabled')).toHaveLength(1);
      // Disabled: new messages fan out to it no more.
      const sent = t.fake.sent.length;

      await t.dispatch('order.shipped', {});
      now += 60 * 60_000;
      await t.deliver();
      expect(t.fake.sent.length).toBe(sent);
      // Re-enabled by hand, it receives again.
      await t.endpoints.update(scope, endpoint.id, { enabled: true });
      t.fake.respondWith(() => 204);
      await t.dispatch('order.shipped', {});
      await t.deliver();
      expect(t.fake.sent.length).toBe(sent + 1);
    } finally {
      clock.mockRestore();
    }
  });
});

describe('endpoints', () => {
  test('CRUD is tenant-scoped; the secret is shown by create, rotate and getSecret only', async () => {
    const t = await boot();
    const { endpoint, secret } = await t.endpoints.create(scope, {
      url: 'https://hooks.example.com/x',
      eventTypes: ['order.shipped'],
      description: 'main',
      metadata: { team: 'ops' },
    });

    expect(secret).toMatch(/^whsec_/);
    expect(JSON.stringify(endpoint)).not.toContain(secret.slice(6));
    expect(await t.endpoints.getSecret(scope, endpoint.id)).toBe(secret);
    await expect(t.endpoints.get({ tenant: 'other' }, endpoint.id)).rejects.toBeInstanceOf(
      WebhookEndpointNotFoundError,
    );
    await expect(t.endpoints.delete({ tenant: 'other' }, endpoint.id)).rejects.toBeInstanceOf(
      WebhookEndpointNotFoundError,
    );
    const updated = await t.endpoints.update(scope, endpoint.id, {
      eventTypes: ['*'],
      description: null,
    });

    expect(updated).toMatchObject({
      eventTypes: ['*'],
      description: undefined,
      metadata: { team: 'ops' },
    });
    expect((await t.endpoints.list(scope)).map((e) => e.id)).toEqual([endpoint.id]);
    expect(await t.endpoints.list({ tenant: 'other' })).toEqual([]);
    await t.endpoints.delete(scope, endpoint.id);
    await expect(t.endpoints.get(scope, endpoint.id)).rejects.toBeInstanceOf(
      WebhookEndpointNotFoundError,
    );
  });

  test('refuses bad URLs, unknown types and malformed secrets with InvalidWebhookEndpointError', async () => {
    const t = await boot();

    for (const input of [
      { url: 'http://hooks.example.com/', eventTypes: ['*'] },
      { url: 'https://127.0.0.1/', eventTypes: ['*'] },
      { url: 'https://hooks.example.com/', eventTypes: ['order.lost'] },
      { url: 'https://hooks.example.com/', eventTypes: [] },
      { url: 'https://hooks.example.com/', eventTypes: ['*'], secret: 'whsec_c2hvcnQ=' },
    ])
      await expect(t.endpoints.create(scope, input)).rejects.toBeInstanceOf(
        InvalidWebhookEndpointError,
      );
  });

  test('a supplied whsec_ secret is kept (migrating from another sender)', async () => {
    const t = await boot();
    const secret = 'whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw';
    const created = await t.endpoints.create(scope, {
      url: 'https://h.example.com/',
      eventTypes: ['*'],
      secret,
    });

    expect(created.secret).toBe(secret);
  });

  test('rotation: both secrets sign during the overlap, then only the new one', async () => {
    const t = await boot({ secretRotationOverlap: '1h' });
    const { endpoint, secret: old } = await t.endpoints.create(scope, {
      url: 'https://h.example.com/',
      eventTypes: ['*'],
    });
    const rotated = await t.endpoints.rotateSecret(scope, endpoint.id);

    expect(rotated.secret).not.toBe(old);
    expect(rotated.previousSecretExpiresAt).toBeInstanceOf(Date);
    await t.dispatch('order.shipped', {});
    await t.deliver();
    const during = t.fake.sent.at(-1)!;

    expect(during.headers['webhook-signature']!.split(' ')).toHaveLength(2);
    expect(during.isSignedWith(old)).toBe(true);
    expect(during.isSignedWith(rotated.secret)).toBe(true);

    const clock = spyOn(Date, 'now').mockImplementation(
      () => rotated.previousSecretExpiresAt!.getTime() + 1,
    );

    try {
      await t.dispatch('order.shipped', {});
      await t.deliver();
      const after = t.fake.sent.at(-1)!;

      expect(after.headers['webhook-signature']!.split(' ')).toHaveLength(1);
      expect(after.isSignedWith(rotated.secret)).toBe(true);
      expect(after.isSignedWith(old)).toBe(false);
    } finally {
      clock.mockRestore();
    }

    // overlap 0 retires the old secret at once
    const again = await t.endpoints.rotateSecret(scope, endpoint.id, { overlap: 0 });

    expect(again.previousSecretExpiresAt).toBeUndefined();
  });

  test('deleting an endpoint fails its pending deliveries', async () => {
    const t = await boot();
    const { endpoint } = await t.endpoints.create(scope, {
      url: 'https://h.example.com/',
      eventTypes: ['*'],
    });

    await t.dispatch('order.shipped', {});
    await t.app.get((await import('bunavel/outbox')).OutboxRelay).runOnce();
    await t.endpoints.delete(scope, endpoint.id);
    const [d] = await t.deliveries.list(scope);

    expect(d).toMatchObject({ status: 'failed', failureReason: 'endpoint-deleted' });
  });
});

describe('the delivery log', () => {
  test('lists, filters, retries by filter, reports stats and prunes finished deliveries', async () => {
    const t = await boot({ retry: { attempts: 1 } });
    const a = await t.endpoints.create(scope, { url: 'https://a.example.com/', eventTypes: ['*'] });

    await t.endpoints.create(scope, { url: 'https://b.example.com/', eventTypes: ['*'] });
    t.fake.respondWith((s) => (s.url.startsWith('https://a.') ? 500 : 200));
    await t.dispatch('order.shipped', {});
    await t.dispatch('order.cancelled', {});
    await t.deliver();
    expect(await t.deliveries.stats(scope)).toMatchObject({ pending: 0, succeeded: 2, failed: 2 });
    expect(await t.deliveries.list(scope, { status: 'failed' })).toHaveLength(2);
    expect(await t.deliveries.list(scope, { type: 'order.cancelled' })).toHaveLength(2);
    const page1 = await t.deliveries.list(scope, { limit: 3 });
    const page2 = await t.deliveries.list(scope, { limit: 3, after: page1.at(-1)!.id });

    expect(page1).toHaveLength(3);
    expect(page2).toHaveLength(1);

    const detail = await t.deliveries.get(scope, page1[0]!.id);

    expect(detail.attemptLog[0]).toMatchObject({ n: 1 });
    expect(detail.body).toContain('"type"');

    t.fake.respondWith(() => 200);
    expect(await t.deliveries.retry(scope, { endpointId: a.endpoint.id, status: 'failed' })).toBe(
      2,
    );
    await expect(t.deliveries.retry(scope, {})).rejects.toThrow(/resend everything/);
    await t.deliver();
    expect(await t.deliveries.stats()).toMatchObject({ succeeded: 4, failed: 0 });

    expect(await t.deliveries.prune('1h')).toBe(0);
    expect(await t.deliveries.prune(0)).toBe(4);
    expect(await t.deliveries.list(scope)).toEqual([]);
  });

  test('a long response is kept as a bounded excerpt', async () => {
    const t = await boot({ delivery: { maxResponseSize: 10 } });

    await t.endpoints.create(scope, { url: 'https://h.example.com/', eventTypes: ['*'] });
    t.fake.respondWith({ status: 500, body: 'x'.repeat(5000) });
    await t.dispatch('order.shipped', {});
    await t.deliver();
    const [d] = await t.deliveries.list(scope);

    expect((await t.deliveries.get(scope, d!.id)).attemptLog[0]!.response).toBe('x'.repeat(10));
  });
});

describe('configuration', () => {
  test('production refuses the in-memory store unless allowInMemoryStorage', () => {
    const env = process.env.NODE_ENV;

    process.env.NODE_ENV = 'production';

    try {
      expect(() => WebhooksModule.forRoot({})).toThrow(WebhooksConfigError);
      expect(() => WebhooksModule.forRoot({ allowInMemoryStorage: true })).not.toThrow();
    } finally {
      process.env.NODE_ENV = env;
    }
  });

  test('bad options fail where forRoot() is called', () => {
    expect(() => WebhooksModule.forRoot({ eventTypes: ['a b'] })).toThrow(WebhooksConfigError);
    expect(() =>
      WebhooksModule.forRoot({ delivery: { timeout: '1m' }, worker: { lease: '1m' } }),
    ).toThrow(/80%/);
    expect(() => WebhooksModule.forRoot({ encryption: { keys: ['short'] } })).toThrow(/32 bytes/);
    expect(() =>
      WebhooksModule.forRoot({ receivers: { x: { scheme: 'nope' as 'standard', secret: 's' } } }),
    ).toThrow(WebhooksConfigError);
    expect(() => WebhooksModule.forRoot({ delivery: { allowedAddresses: ['nope'] } })).toThrow(
      WebhooksConfigError,
    );
  });
});
