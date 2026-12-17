import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import type { Server } from 'bun';
import { Controller, Post, type Ctx } from 'bunavel';
import { Outbox, OutboxInbox, OutboxRelay } from 'bunavel/outbox';
import {
  AddressPolicy,
  HttpWebhookTransport,
  MemoryWebhookStore,
  VerifyWebhook,
  WebhookDeliveries,
  WebhookEndpoints,
  WebhookWorker,
  Webhooks,
  WebhooksEvents,
  WebhooksStorage,
  incomingWebhook,
  type WebhookRequest,
  type WebhookResponse,
  type WebhookSendOptions,
  type WebhookTransport,
  type WebhooksModuleOptions,
} from 'bunavel/webhooks';
import { signWebhook } from 'bunavel/webhooks/testing';
import { bootWebhooks, type Booted } from './fixtures/webhooks-app';
import { makeCerts } from './fixtures/webhooks-tls';

/* Regression tests for the review findings, one block per finding. */

const booted: Booted[] = [];
const servers: Server<unknown>[] = [];

afterEach(async () => {
  while (booted.length) await booted.pop()!.close();

  while (servers.length) await servers.pop()!.stop(true);
});

async function boot(
  options: WebhooksModuleOptions = {},
  extra: Parameters<typeof bootWebhooks>[1] = {},
) {
  const b = await bootWebhooks(options, extra);

  booted.push(b);
  const outbox = b.app.get(Outbox);
  const webhooks = b.app.get(Webhooks);

  return {
    ...b,
    endpoints: b.app.get(WebhookEndpoints),
    deliveries: b.app.get(WebhookDeliveries),
    store: b.app.get(WebhooksStorage).store,
    dispatch: (type: string, data: unknown, tenant = 'a', id?: string) =>
      outbox.transaction((tx) => webhooks.dispatch(tx, { type, tenant, data, id })),
  };
}

describe('1. a reused message id never sends the first body', () => {
  test('across tenants and within one: the fan-out refuses it and the outbox dead-letters it', async () => {
    const t = await boot();

    await t.endpoints.create({ tenant: 'a' }, { url: 'https://a.example.com/', eventTypes: ['*'] });
    await t.endpoints.create({ tenant: 'b' }, { url: 'https://b.example.com/', eventTypes: ['*'] });
    await t.dispatch('order.shipped', { secret: 'tenant-a-only' }, 'a', 'msg_fixed');
    await t.deliver();
    expect(t.fake.sent).toHaveLength(1);
    // Outbox retention forgets the first message, then the id is dispatched again.
    await t.sql`delete from bunavel_outbox_messages`;
    await t.dispatch('order.shipped', { n: 2 }, 'b', 'msg_fixed');
    await t.dispatch('order.shipped', { n: 3 }, 'a', 'msg_fixed2');
    await t.sql`delete from bunavel_outbox_messages where id = 'msg_fixed2' and status = 'published'`;
    await t.deliver();
    expect(t.fake.sent.map((s) => s.url)).toEqual([
      'https://a.example.com/',
      'https://a.example.com/',
    ]);
    expect(
      t.fake.sent.some((s) => s.body.includes('tenant-a-only') && s.url.startsWith('https://b.')),
    ).toBe(false);
    expect(await t.app.get(Outbox).stats()).toMatchObject({ dead: 1 });
    // Same tenant, another body: refused too.
    await t.sql`delete from bunavel_outbox_messages where status != 'dead'`;
    await t.dispatch('order.shipped', { n: 4 }, 'a', 'msg_fixed2');
    await t.deliver();
    expect(t.fake.sent).toHaveLength(2);
    expect(await t.app.get(Outbox).stats()).toMatchObject({ dead: 2 });
  });
});

describe('2. delivery log calls need a tenant', () => {
  test('list, get, retry and a scoped stats refuse a missing tenant; stats() spans tenants', async () => {
    const t = await boot();
    const noTenant = {} as { tenant: string };

    await expect(t.deliveries.list(noTenant)).rejects.toThrow(/tenant/);
    await expect(t.deliveries.get(noTenant, 'dlv_x')).rejects.toThrow(/tenant/);
    await expect(t.deliveries.retry(noTenant, { status: 'failed' })).rejects.toThrow(/tenant/);
    await expect(t.deliveries.stats(noTenant)).rejects.toThrow(/tenant/);
    expect(await t.deliveries.stats()).toMatchObject({ pending: 0 });
  });
});

describe('3. no delivery outlives its lease', () => {
  test('the batch is clamped to what the lanes can send within the lease', async () => {
    const t = await boot({
      worker: { enabled: false, lease: 1000, batchSize: 10, concurrency: 1 },
      delivery: { timeout: 400 },
    });

    expect(t.app.get(WebhookWorker).batch).toBe(2);
    await t.endpoints.create({ tenant: 'a' }, { url: 'https://h.example.com/', eventTypes: ['*'] });

    for (let i = 0; i < 5; i++) await t.dispatch('order.shipped', { i });

    await t.app.get(OutboxRelay).runOnce();
    expect(await t.app.get(WebhookWorker).runOnce()).toMatchObject({ claimed: 2, delivered: 2 });
  });

  test('a row that could no longer finish inside the lease is handed back unsent', async () => {
    const t = await boot({
      worker: { enabled: false, lease: 1000, concurrency: 1 },
      delivery: { timeout: 400 },
    });

    await t.endpoints.create({ tenant: 'a' }, { url: 'https://h.example.com/', eventTypes: ['*'] });
    await t.dispatch('order.shipped', { i: 1 });
    await t.dispatch('order.shipped', { i: 2 });
    await t.app.get(OutboxRelay).runOnce();
    let now = Date.now();
    const clock = spyOn(Date, 'now').mockImplementation(() => now);

    try {
      t.fake.respondWith(() => {
        now += 700; // the first send ate most of the lease

        return 204;
      });
      expect(await t.app.get(WebhookWorker).runOnce()).toMatchObject({
        claimed: 2,
        delivered: 1,
        released: 1,
      });
      expect(await t.deliveries.stats({ tenant: 'a' })).toMatchObject({
        pending: 1,
        leased: 0,
        due: 1,
      });
      const [pending] = await t.deliveries.list({ tenant: 'a' }, { status: 'pending' });

      expect(pending!.attempts).toBe(0);
    } finally {
      clock.mockRestore();
    }
  });
});

const handled: string[] = [];
let gate: Promise<void> = Promise.resolve();

@Controller('/r')
class ReviewHooks {
  @Post('/slow')
  @VerifyWebhook('p')
  async slow(ctx: Ctx) {
    handled.push(incomingWebhook(ctx).id);
    await gate;

    return null;
  }

  @Post('/error-response')
  @VerifyWebhook('p')
  errorResponse(ctx: Ctx) {
    handled.push(incomingWebhook(ctx).id);

    return new Response('later', { status: 500 });
  }

  @Post('/error-status')
  @VerifyWebhook('p')
  errorStatus(ctx: Ctx) {
    handled.push(incomingWebhook(ctx).id);
    ctx.status(503);

    return { retry: true };
  }

  @Post('/stale')
  @VerifyWebhook('stale')
  stale(ctx: Ctx) {
    handled.push(incomingWebhook(ctx).id);

    return null;
  }
}

describe('4. incoming deliveries of one id never run the handler twice', () => {
  const SECRET = 'whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw';
  const bootIn = () =>
    boot(
      {
        outgoing: false,
        receivers: {
          p: { scheme: 'standard', secret: SECRET },
          stale: { scheme: 'standard', secret: SECRET, claimTimeout: '20ms' },
        },
      },
      { controllers: [ReviewHooks] },
    );

  const send = (t: Booted, path: string, id: string) => {
    const s = signWebhook({ scheme: 'standard', secret: SECRET, payload: { x: 1 }, id });

    return t.app.handle(path, { method: 'POST', headers: s.headers, body: s.body });
  };

  afterEach(() => {
    handled.length = 0;
  });

  test('a copy arriving while the first runs gets 409; afterwards a replay gets an empty 200', async () => {
    const t = await bootIn();
    let open!: () => void;

    gate = new Promise((r) => (open = r));
    const first = send(t, '/r/slow', 'msg_c1');

    while (handled.length === 0) await Bun.sleep(1);

    expect((await send(t, '/r/slow', 'msg_c1')).status).toBe(409);
    open();
    expect((await first).status).toBe(204);
    const replay = await send(t, '/r/slow', 'msg_c1');

    expect(replay.status).toBe(200);
    expect(await replay.text()).toBe('');
    expect(handled).toEqual(['msg_c1']);
  });

  test('a handler that returns or sets an error status records nothing: the retry runs it', async () => {
    const t = await bootIn();

    expect((await send(t, '/r/error-response', 'msg_e1')).status).toBe(500);
    expect((await send(t, '/r/error-response', 'msg_e1')).status).toBe(500);
    expect((await send(t, '/r/error-status', 'msg_e2')).status).toBe(503);
    expect((await send(t, '/r/error-status', 'msg_e2')).status).toBe(503);
    expect(handled).toEqual(['msg_e1', 'msg_e1', 'msg_e2', 'msg_e2']);
  });

  test('a claim left by a crashed process expires after claimTimeout', async () => {
    const t = await bootIn();

    await t.app.get(OutboxInbox).record('webhooks:stale:claim', 'msg_s1');
    expect((await send(t, '/r/stale', 'msg_s1')).status).toBe(409);
    await Bun.sleep(30);
    expect((await send(t, '/r/stale', 'msg_s1')).status).toBe(204);
    expect(handled).toEqual(['msg_s1']);
  });
});

describe('5. a shutdown abort is not a failed attempt', () => {
  test('the aborted delivery is handed back uncharged and due now', async () => {
    const state = { reached: false };
    const hanging: WebhookTransport = {
      send: (_req: WebhookRequest, { signal }: WebhookSendOptions) =>
        new Promise<WebhookResponse>((_resolve, reject) => {
          state.reached = true;
          signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        }),
    };
    const t = await boot({
      transport: hanging,
      worker: { enabled: false, shutdownTimeout: 10 },
      retry: { attempts: 1 },
    });

    await t.endpoints.create({ tenant: 'a' }, { url: 'https://h.example.com/', eventTypes: ['*'] });
    await t.dispatch('order.shipped', {});
    await t.app.get(OutboxRelay).runOnce();
    const worker = t.app.get(WebhookWorker);

    worker.start();

    while (!state.reached) await Bun.sleep(1);

    await worker.stop();
    const [d] = await t.deliveries.list({ tenant: 'a' });

    expect(d).toMatchObject({ status: 'pending', attempts: 0 });
    expect((await t.deliveries.get({ tenant: 'a' }, d!.id)).attemptLog).toEqual([]);
    expect(t.events.filter((e) => e.type !== 'endpoint-disabled')).toEqual([]);
  });
});

describe('6. DNS resolution counts toward the timeout', () => {
  test('a lookup that never answers fails when the signal aborts', async () => {
    const t = new HttpWebhookTransport({
      allowHttp: false,
      allowPrivateNetworks: false,
      allowedAddresses: [],
      lookup: () => new Promise(() => {}),
    });
    const started = Date.now();
    const req = {
      url: 'https://slow-dns.example.test/',
      headers: {},
      body: '{}',
      deliveryId: 'd',
      messageId: 'm',
      endpointId: 'e',
      tenant: 't',
      type: 'x',
      attempt: 1,
    };

    await expect(
      t.send(req, { signal: AbortSignal.timeout(50), maxResponseSize: 10 }),
    ).rejects.toThrow();
    expect(Date.now() - started).toBeLessThan(1000);
  });
});

describe('7. a late 429/5xx pauses the endpoint briefly, not for the backoff', () => {
  test('Retry-After when given, else a capped short pause; a longer pause is kept', async () => {
    const t = await boot({
      retry: { attempts: 20, backoff: { delay: '1h', factor: 2, maxDelay: '1d' } },
    });
    const { endpoint } = await t.endpoints.create(
      { tenant: 'a' },
      { url: 'https://h.example.com/', eventTypes: ['*'] },
    );
    const pausedFor = async () =>
      ((await t.store.getEndpoint(endpoint.id))!.pausedUntil ?? 0) - Date.now();

    t.fake.respondWith(503);
    await t.dispatch('order.shipped', {});
    await t.deliver();
    expect(await pausedFor()).toBeLessThanOrEqual(5_000);
    expect(await pausedFor()).toBeGreaterThan(3_000);
    const [d] = await t.deliveries.list({ tenant: 'a' });

    expect(d!.nextAttemptAt!.getTime() - Date.now()).toBeGreaterThan(40 * 60_000); // its own backoff

    await t.store.updateEndpoint(endpoint.id, { pausedUntil: null });
    t.fake.respondWith({ status: 429, headers: { 'retry-after': '120' } });
    await t.dispatch('order.shipped', {});
    await t.deliver();
    expect(await pausedFor()).toBeGreaterThan(110_000);

    const far = Date.now() + 10 * 60_000;

    await t.store.updateEndpoint(endpoint.id, { pausedUntil: null });
    t.fake.respondWith(() => 503);
    await t.dispatch('order.shipped', {});
    await t.store.updateEndpoint(endpoint.id, { pausedUntil: null });
    await t.app.get(OutboxRelay).runOnce();
    const [fresh] = (await t.deliveries.list({ tenant: 'a' }, { status: 'pending' })).filter(
      (x) => x.attempts === 0,
    );

    expect(fresh).toBeDefined();
    // Another sender set a longer pause meanwhile: the short 503 pause doesn't shorten it.
    const realGet = t.store.getEndpoint.bind(t.store);
    let calls = 0;
    const spy = spyOn(t.store, 'getEndpoint').mockImplementation(async (id, tenant) => {
      if (++calls === 2) await t.store.updateEndpoint(endpoint.id, { pausedUntil: far });

      return realGet(id, tenant);
    });

    try {
      await t.app.get(WebhookWorker).runOnce();
    } finally {
      spy.mockRestore();
    }

    expect((await t.store.getEndpoint(endpoint.id))!.pausedUntil).toBe(far);
  });
});

describe('8. re-encryption never undoes a concurrent rotation', () => {
  test('the write is compare-and-swap; a miss re-reads', async () => {
    const key = () => Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64');
    const [k1, k2] = [key(), key()];
    const store = new MemoryWebhookStore();
    const first = await boot({ store, encryption: { keys: [k1] } });
    const { endpoint } = await first.endpoints.create(
      { tenant: 'a' },
      { url: 'https://h.example.com/', eventTypes: ['*'] },
    );

    await first.close();
    booted.pop();
    const second = await boot({ store, encryption: { keys: [k2, k1] } });
    let rotated = '';
    const realSwap = store.swapSecrets.bind(store);
    let calls = 0;
    const spy = spyOn(store, 'swapSecrets').mockImplementation(async (...args) => {
      if (++calls === 1)
        rotated = (await second.endpoints.rotateSecret({ tenant: 'a' }, endpoint.id)).secret;

      return realSwap(...args);
    });

    try {
      expect(await second.endpoints.reencryptSecrets()).toBe(0); // rotation already re-sealed it
    } finally {
      spy.mockRestore();
    }

    expect(calls).toBe(1);
    expect(await second.endpoints.getSecret({ tenant: 'a' }, endpoint.id)).toBe(rotated);
  });
});

describe('9. a rejecting async event subscriber is logged, not fatal', () => {
  test('onEvent and on() listeners', async () => {
    const errors: string[] = [];
    const logger = { debug() {}, info() {}, warn() {}, error: (m: string) => void errors.push(m) };
    const t = await boot({ logger, onEvent: async () => Promise.reject(new Error('boom')) });

    t.app.get(WebhooksEvents).on((async () => {
      throw new Error('boom 2');
    }) as () => void);
    await t.endpoints.create({ tenant: 'a' }, { url: 'https://h.example.com/', eventTypes: ['*'] });
    await t.dispatch('order.shipped', {});
    await t.deliver();
    await Bun.sleep(1);
    expect(errors).toEqual([
      'a webhooks delivered subscriber threw',
      'a webhooks delivered subscriber threw',
    ]);
  });
});

describe('10. more metadata and NAT64 addresses', () => {
  const lax = new AddressPolicy({ allowPrivateNetworks: true, allowedAddresses: [] });
  const strict = new AddressPolicy({ allowPrivateNetworks: false, allowedAddresses: [] });

  test.each(['168.63.129.16', 'fd20:ce::254', '::ffff:168.63.129.16'])(
    '%s is always blocked',
    (ip) => {
      expect(lax.check(ip)).toEqual({ allowed: false, reason: 'metadata-or-reserved' });
    },
  );
  test('64:ff9b:1::/48 is non-public, not decoded as an IPv4 address', () => {
    expect(strict.check('64:ff9b:1::808:808')).toEqual({
      allowed: false,
      reason: 'private-network',
    });
    expect(strict.check('64:ff9b:1:abcd::1')).toEqual({
      allowed: false,
      reason: 'private-network',
    });
    expect(strict.check('64:ff9b::808:808')).toEqual({ allowed: true });
  });
});

describe('11. prune batch', () => {
  test('a batch of 0 or less is refused', async () => {
    const t = await boot();

    await expect(t.deliveries.prune('1d', 0)).rejects.toThrow(RangeError);
    await expect(t.deliveries.prune('1d', -1)).rejects.toThrow(RangeError);
  });
});

describe('12. more coverage', () => {
  const certs = makeCerts('hooks.partner.test');

  test.skipIf(!certs)(
    'HTTPS to a pinned IP verifies the certificate against the hostname',
    async () => {
      const server = Bun.serve({
        hostname: '127.0.0.1',
        port: 0,
        tls: { cert: certs!.cert, key: certs!.key },
        fetch: (req) => new Response(`host=${req.headers.get('host')}`),
      });

      servers.push(server);
      const transport = (name: string, ca: string | undefined) => ({
        t: new HttpWebhookTransport({
          allowHttp: false,
          allowPrivateNetworks: true,
          allowedAddresses: [],
          ca,
          lookup: async () => [{ address: '127.0.0.1' }],
        }),
        url: `https://${name}:${server.port}/hook`,
      });
      const req = (url: string) => ({
        url,
        headers: {},
        body: '{}',
        deliveryId: 'd',
        messageId: 'm',
        endpointId: 'e',
        tenant: 't',
        type: 'x',
        attempt: 1,
      });
      const opts = () => ({ signal: AbortSignal.timeout(5000), maxResponseSize: 100 });
      const ok = transport('hooks.partner.test', certs!.ca);
      const res = await ok.t.send(req(ok.url), opts());

      expect(res.status).toBe(200);
      expect(res.body).toBe(`host=hooks.partner.test:${server.port}`);
      // Same IP, another name: the certificate doesn't cover it.
      const wrongName = transport('other.partner.test', certs!.ca);

      await expect(wrongName.t.send(req(wrongName.url), opts())).rejects.toThrow();
      // Without the CA, the self-signed chain isn't trusted.
      const noCa = transport('hooks.partner.test', undefined);

      await expect(noCa.t.send(req(noCa.url), opts())).rejects.toThrow();
    },
  );

  test('IDN hostnames are checked in their punycode form', async () => {
    const looked: string[] = [];
    const t = new HttpWebhookTransport({
      allowHttp: false,
      allowPrivateNetworks: false,
      allowedAddresses: [],
      lookup: async (host) => {
        looked.push(host);

        return [{ address: '10.0.0.5' }];
      },
    });
    const req = (url: string) => ({
      url,
      headers: {},
      body: '{}',
      deliveryId: 'd',
      messageId: 'm',
      endpointId: 'e',
      tenant: 't',
      type: 'x',
      attempt: 1,
    });
    const opts = () => ({ signal: AbortSignal.timeout(2000), maxResponseSize: 10 });

    await expect(t.send(req('https://bücher.example/hook'), opts())).rejects.toThrow(/blocked/);
    expect(looked).toEqual(['xn--bcher-kva.example']);

    // Unicode forms that normalize to blocked hosts are refused before any lookup.
    for (const url of ['https://ⓛⓞⓒⓐⓛⓗⓞⓢⓣ/', 'https://１２７.０.０.１/', 'https://LOCALHOST./'])
      await expect(t.send(req(url), opts())).rejects.toThrow(/blocked|refused/);

    expect(looked).toHaveLength(1);
  });

  test('secrets never appear in list(), get(), events or logs', async () => {
    const logs: string[] = [];
    const record = (m: string, e?: unknown) =>
      void logs.push(`${m} ${e instanceof Error ? e.message : ''}`);
    const logger = { debug: record, info: record, warn: record, error: record };
    const t = await boot({
      logger,
      retry: { attempts: 2, backoff: { delay: 0 } },
      secretRotationOverlap: '1h',
    });
    const scope = { tenant: 'a' };
    const { endpoint, secret } = await t.endpoints.create(scope, {
      url: 'https://h.example.com/',
      eventTypes: ['*'],
    });
    const { secret: next } = await t.endpoints.rotateSecret(scope, endpoint.id);

    t.fake.respondWith(500, 410);
    await t.dispatch('order.shipped', {});
    await t.deliver();
    await Bun.sleep(2);
    await t.deliver();
    const seen = JSON.stringify([
      await t.endpoints.list(scope),
      await t.endpoints.get(scope, endpoint.id),
      await t.deliveries.list(scope),
      t.events,
      logs,
    ]);

    expect(logs.length).toBeGreaterThan(0);

    for (const s of [secret, next]) {
      expect(seen).not.toContain(s);
      expect(seen).not.toContain(s.slice('whsec_'.length));
    }
  });
});
