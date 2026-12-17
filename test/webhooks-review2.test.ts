import { afterEach, describe, expect, test } from 'bun:test';
import { OutboxRelay } from 'bunavel/outbox';
import {
  WebhookDeliveries,
  WebhookEndpoints,
  WebhookVerifier,
  WebhookWorker,
  WebhooksModule,
  WebhooksStorage,
  type WebhookResponse,
  type WebhookSendOptions,
  type WebhookStore,
  type WebhooksModuleOptions,
} from 'bunavel/webhooks';
import { signWebhook } from 'bunavel/webhooks/testing';
import { bootWebhooks, type Booted } from './fixtures/webhooks-app';

/* Regression tests for the second review round, one block per finding. */

const booted: Booted[] = [];

afterEach(async () => {
  while (booted.length) await booted.pop()!.close();
});

async function boot(options: WebhooksModuleOptions = {}) {
  const b = await bootWebhooks(options);

  booted.push(b);

  const deliver = async () => {
    await b.app.get(OutboxRelay).runOnce();

    return b.app.get(WebhookWorker).runOnce();
  };

  const dispatch = (data: unknown = {}) =>
    b.sql.begin(async (tx) => {
      const { Webhooks } = await import('bunavel/webhooks');

      await b.app.get(Webhooks).dispatch(tx, { type: 'order.shipped', tenant: 'a', data });
    });
  const endpoint = () =>
    b.app
      .get(WebhookEndpoints)
      .create({ tenant: 'a' }, { url: 'https://h.example.com/', eventTypes: ['*'] });

  return {
    ...b,
    deliver,
    dispatch,
    endpoint,
    store: b.app.get(WebhooksStorage).store as WebhookStore,
    deliveries: b.app.get(WebhookDeliveries),
  };
}

const SECRET = 'whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw';

async function verified(t: Booted, id: string) {
  const s = signWebhook({ scheme: 'standard', secret: SECRET, payload: { x: 1 }, id });

  return t.app
    .get(WebhookVerifier)
    .verify('p', { headers: new Headers(s.headers), body: new TextEncoder().encode(s.body) });
}

const incoming = (claimTimeout = '5m') =>
  boot({
    outgoing: false,
    receivers: { p: { scheme: 'standard', secret: SECRET, claimTimeout: claimTimeout as '5m' } },
  });

describe('1. claiming checks "processed" in the same step', () => {
  test('a copy claiming right after the first finished finds it done', async () => {
    const t = await incoming();
    const a = await verified(t, 'msg_1');
    const b = await verified(t, 'msg_1');

    expect(await a.claim()).toBe('claimed');
    expect(await b.seen()).toBe(false); // looked while A was in its handler
    await a.markProcessed();
    expect(await b.claim()).toBe('done');
  });
});

describe('2. claims are fenced to their owner and renewed', () => {
  test('a long handler keeps its claim past claimTimeout', async () => {
    const t = await incoming('150ms');
    const a = await verified(t, 'msg_2');

    expect(await a.claim()).toBe('claimed');
    await Bun.sleep(400);
    expect(await (await verified(t, 'msg_2')).claim()).toBe('busy');
    await a.release();
    expect(await (await verified(t, 'msg_2')).claim()).toBe('claimed');
  });

  test('release deletes only its own claim', async () => {
    const t = await incoming('5m');
    const a = await verified(t, 'msg_3');

    expect(await a.claim()).toBe('claimed');
    // A's claim was taken over by another instance (its row replaced).
    await t.sql`delete from bunavel_outbox_inbox where consumer = 'webhooks:p:claim'`;
    const other = Date.now() + 1000; // the other owner's token

    await t.sql`insert into bunavel_outbox_inbox (consumer, message_id, processed_at) values ('webhooks:p:claim', 'msg_3', ${other})`;
    await a.release();
    expect(await (await verified(t, 'msg_3')).claim()).toBe('busy');
  });
});

describe('3. a result is always recordable, and attempts always end', () => {
  test('NUL bytes and lone surrogates are stripped from stored text', async () => {
    const t = await boot();

    await t.endpoint();
    t.fake.respondWith({ status: 500, body: 'O\u0000K\uD800!' });
    await t.dispatch();
    await t.deliver();
    const [d] = await t.deliveries.list({ tenant: 'a' });
    const [attempt] = (await t.deliveries.get({ tenant: 'a' }, d!.id)).attemptLog;

    expect(attempt!.response).toBe('OK�!');
  });

  test('a store that refuses the result: released with backoff, charged, then exhausted', async () => {
    const t = await boot({ retry: { attempts: 2, backoff: { delay: 1 } } });

    await t.endpoint();
    const real = t.store.completeAttempt.bind(t.store);

    t.store.completeAttempt = async (...args) => {
      if (args[2].status !== 'failed') throw new Error('invalid byte sequence');

      return real(...args);
    };

    await t.dispatch();

    for (let i = 0; i < 6; i++) {
      await t.deliver();
      await Bun.sleep(5);
    }

    expect(t.fake.sent).toHaveLength(2);
    const [d] = await t.deliveries.list({ tenant: 'a' });

    expect(d).toMatchObject({ status: 'failed', failureReason: 'exhausted' });
  });

  test('a throwing retryIf counts as a failed attempt', async () => {
    const t = await boot({
      retry: {
        attempts: 2,
        backoff: { delay: 1 },
        retryIf: () => {
          throw new Error('bug');
        },
      },
    });

    await t.endpoint();
    t.fake.respondWith(() => 500);
    await t.dispatch();

    for (let i = 0; i < 5; i++) {
      await t.deliver();
      await Bun.sleep(5);
    }

    expect(t.fake.sent).toHaveLength(2);
    const [d] = await t.deliveries.list({ tenant: 'a' });

    expect(d).toMatchObject({ status: 'failed', failureReason: 'exhausted' });
  });
});

describe('4. a recovered endpoint is never disabled from a stale snapshot', () => {
  test.each([1, 2])('concurrency %i: success then a blip', async (concurrency) => {
    const t = await boot({ worker: { enabled: false, concurrency } });
    const { endpoint } = await t.endpoint();

    for (let i = 0; i < 3; i++) await t.dispatch({ i });

    await t.store.updateEndpoint(endpoint.id, {
      failingSince: Date.now() - (5 * 24 + 1) * 3_600_000,
    });
    t.fake.respondWith(204, 500);
    await t.deliver();
    const after = await t.app.get(WebhookEndpoints).get({ tenant: 'a' }, endpoint.id);

    expect(after.enabled).toBe(true);
    expect((await t.deliveries.list({ tenant: 'a' })).some((d) => d.status === 'failed')).toBe(
      false,
    );
  });

  test('the disable is compare-and-swap on failing_since', async () => {
    const t = await boot();
    const { endpoint } = await t.endpoint();

    await t.store.updateEndpoint(endpoint.id, { failingSince: 5 });
    expect(
      await t.store.updateEndpointIf(
        endpoint.id,
        { failingSince: 4, enabled: true },
        { enabled: false },
      ),
    ).toBe(false);
    expect(
      await t.store.updateEndpointIf(
        endpoint.id,
        { failingSince: 5, enabled: true },
        { enabled: false },
      ),
    ).toBe(true);
    expect((await t.store.getEndpoint(endpoint.id))!.enabled).toBe(false);
  });
});

describe('5. the worker restarts after a stop that aborted requests', () => {
  test('start() after stop() delivers again', async () => {
    let hang = true;
    const state = { calls: 0 };
    const transport = {
      send: (_r: unknown, { signal }: WebhookSendOptions) =>
        new Promise<WebhookResponse>((resolve, reject) => {
          state.calls++;

          if (signal.aborted) return reject(signal.reason);

          if (!hang) return resolve({ status: 204, headers: new Headers(), body: '' });

          signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        }),
    };
    const t = await boot({
      transport,
      worker: { enabled: false, shutdownTimeout: 10, pollInterval: 20 },
    });

    await t.endpoint();
    await t.dispatch();
    await t.app.get(OutboxRelay).runOnce();
    const worker = t.app.get(WebhookWorker);

    worker.start();

    while (state.calls === 0) await Bun.sleep(1);

    await worker.stop();
    hang = false;
    worker.start();
    const end = Date.now() + 3000;
    let d;

    while (Date.now() < end) {
      [d] = await t.deliveries.list({ tenant: 'a' });

      if (d?.status === 'succeeded') break;

      await Bun.sleep(10);
    }

    await worker.stop();
    expect(d).toMatchObject({ status: 'succeeded', attempts: 1 });
  });
});

describe('6. a receive-only service boots in production', () => {
  test('outgoing: false skips the in-memory store check', () => {
    const env = process.env.NODE_ENV;

    process.env.NODE_ENV = 'production';

    try {
      expect(() =>
        WebhooksModule.forRoot({
          outgoing: false,
          receivers: { p: { scheme: 'github', secret: 's', dedupe: false } },
        }),
      ).not.toThrow();
      expect(() => WebhooksModule.forRoot({})).toThrow(/memory/);
    } finally {
      process.env.NODE_ENV = env;
    }
  });
});

describe('7. retry filters are checked on what is queried', () => {
  test('list options or unknown keys never widen a retry to the whole log', async () => {
    const t = await boot();

    await t.endpoint();
    await t.dispatch();
    await t.deliver();
    await expect(t.deliveries.retry({ tenant: 'a' }, { limit: 1 } as object)).rejects.toThrow(
      /unknown filter keys limit/,
    );
    await expect(t.deliveries.retry({ tenant: 'a' }, { status: undefined })).rejects.toThrow(
      /resend everything/,
    );
    expect(await t.deliveries.retry({ tenant: 'a' }, { status: 'succeeded' })).toBe(1);
  });
});

describe('8. the in-lane lease check keeps a margin for store calls', () => {
  test('slow store calls: the second row is handed back before another worker could lease it', async () => {
    const t = await boot({
      worker: { enabled: false, lease: 1000, concurrency: 1 },
      delivery: { timeout: 400 },
    });

    await t.endpoint();
    await t.dispatch({ i: 0 });
    await t.dispatch({ i: 1 });
    await t.app.get(OutboxRelay).runOnce();
    const realNow = Date.now;
    let now = realNow();

    Date.now = () => now;

    try {
      const s = t.store as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>;

      for (const m of ['getEndpoint', 'getMessage', 'listAttempts']) {
        const real = s[m]!.bind(t.store);

        s[m] = async (...a: unknown[]) => {
          now += 60;

          return real(...a);
        };
      }

      t.fake.respondWith(() => {
        now += 390;

        return 204;
      });
      const round = await t.app.get(WebhookWorker).runOnce();

      expect(round).toMatchObject({ claimed: 2, delivered: 1, released: 1 });
      expect(now - realNow()).toBeLessThan(1000);
    } finally {
      Date.now = realNow;
    }
  });
});
