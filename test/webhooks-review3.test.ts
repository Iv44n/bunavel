import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { OutboxInbox, OutboxRelay, OutboxStore } from 'bunavel/outbox';
import {
  WebhookEndpoints,
  WebhookVerifier,
  WebhookWorker,
  Webhooks,
  WebhooksStorage,
  type WebhooksModuleOptions,
} from 'bunavel/webhooks';
import { signWebhook } from 'bunavel/webhooks/testing';
import { InboxClaims } from '../packages/webhooks/src/incoming/inbox-claims';
import { bootWebhooks, type Booted } from './fixtures/webhooks-app';

/* Regression tests for the third review round. */

const booted: Booted[] = [];

afterEach(async () => {
  while (booted.length) await booted.pop()!.close();
});

async function boot(options: WebhooksModuleOptions = {}) {
  const b = await bootWebhooks(options);

  booted.push(b);

  return b;
}

const SECRET = 'whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw';

async function verified(t: Booted, id: string) {
  const s = signWebhook({ scheme: 'standard', secret: SECRET, payload: {}, id });

  return t.app
    .get(WebhookVerifier)
    .verify('p', { headers: new Headers(s.headers), body: new TextEncoder().encode(s.body) });
}

describe('1. timeout at exactly 80% of the lease still delivers', () => {
  test("a lane's first row always starts, even after a slow claim", async () => {
    const t = await boot({
      worker: { enabled: false, lease: 10_000 },
      delivery: { timeout: 8_000 },
    });
    const store = t.app.get(WebhooksStorage).store;

    await t.app
      .get(WebhookEndpoints)
      .create({ tenant: 'a' }, { url: 'https://h.example.com/', eventTypes: ['*'] });
    await t.sql.begin((tx) =>
      t.app.get(Webhooks).dispatch(tx, { type: 'order.shipped', tenant: 'a', data: {} }),
    );
    await t.app.get(OutboxRelay).runOnce();
    const real = store.claimDeliveries.bind(store);

    store.claimDeliveries = async (...a) => {
      const rows = await real(...a);

      await Bun.sleep(2);

      return rows;
    };

    expect(await t.app.get(WebhookWorker).runOnce()).toMatchObject({
      claimed: 1,
      delivered: 1,
      released: 0,
    });
  });
});

describe('2. a hung handler holds its claim at most maxProcessing', () => {
  test('renewal stops after maxProcessing, then the claim expires', async () => {
    const t = await boot({
      outgoing: false,
      receivers: {
        p: { scheme: 'standard', secret: SECRET, claimTimeout: '60ms', maxProcessing: '150ms' },
      },
    });
    const hung = await verified(t, 'msg_h');

    expect(await hung.claim()).toBe('claimed'); // never released
    await Bun.sleep(100); // past claimTimeout, within maxProcessing: renewed
    expect(await (await verified(t, 'msg_h')).claim()).toBe('busy');
    await Bun.sleep(250); // renewal stopped at 150ms; expired 60ms later
    expect(await (await verified(t, 'msg_h')).claim()).toBe('claimed');
    await hung.release();
  });
});

describe('3. a success clears the failure clock as stored now', () => {
  test('a failure overlapping the successful request is cleared; a running newer pause is kept', async () => {
    const t = await boot();
    const store = t.app.get(WebhooksStorage).store;
    const { endpoint } = await t.app
      .get(WebhookEndpoints)
      .create({ tenant: 'a' }, { url: 'https://h.example.com/', eventTypes: ['*'] });
    let pause = 0;

    t.fake.respondWith(() => {
      // While this request is in flight, another delivery to the endpoint fails (and a 429 pauses it).
      void store.updateEndpoint(endpoint.id, {
        failingSince: Date.now() - 1000,
        pausedUntil: pause || null,
      });

      return 204;
    });
    await t.sql.begin((tx) =>
      t.app.get(Webhooks).dispatch(tx, { type: 'order.shipped', tenant: 'a', data: 1 }),
    );
    pause = Date.now() + 60_000;
    await t.deliver();
    let row = (await store.getEndpoint(endpoint.id))!;

    expect(row.failingSince).toBeNull();
    expect(row.pausedUntil).toBe(pause); // still running: kept

    pause = Date.now() - 1; // an expired pause is cleared
    await store.updateEndpoint(endpoint.id, { pausedUntil: null });
    await t.sql.begin((tx) =>
      t.app.get(Webhooks).dispatch(tx, { type: 'order.shipped', tenant: 'a', data: 2 }),
    );
    await t.deliver();
    row = (await store.getEndpoint(endpoint.id))!;
    expect(row).toMatchObject({ failingSince: null, pausedUntil: null });
  });
});

describe('claim nits', () => {
  const setup = async () => {
    const t = await boot({
      outgoing: false,
      receivers: { p: { scheme: 'standard', secret: SECRET } },
    });
    const claims = new InboxClaims(t.app.get(OutboxInbox), t.app.get(OutboxStore));

    return { t, claims };
  };

  test('a renew whose update landed with its reply lost still holds the claim', async () => {
    const { t, claims } = await setup();
    const found = await claims.claim('c', 'm1', 60_000);

    if (found.state !== 'claimed') throw new Error('not claimed');

    const next = found.token + 5;

    await t.sql`update bunavel_outbox_inbox set processed_at = ${next} where consumer = 'c:claim' and message_id = 'm1'`;
    expect(await claims.renew('c', 'm1', [found.token], next)).toBe(next);
    // Someone else's token: lost.
    await t.sql`update bunavel_outbox_inbox set processed_at = ${next + 1000} where consumer = 'c:claim'`;
    expect(await claims.renew('c', 'm1', [next], next + 1)).toBeUndefined();
  });

  test('a failing "processed" check releases the fresh claim', async () => {
    const { t, claims } = await setup();
    const inbox = t.app.get(OutboxInbox);
    const spy = spyOn(inbox, 'has').mockImplementationOnce(async () => {
      throw new Error('db down');
    });

    await expect(claims.claim('c', 'm2', 60_000)).rejects.toThrow('db down');
    spy.mockRestore();
    expect((await claims.claim('c', 'm2', 60_000)).state).toBe('claimed');
  });

  test('release waits for a renew in flight', async () => {
    const t = await boot({
      outgoing: false,
      receivers: { p: { scheme: 'standard', secret: SECRET, claimTimeout: '30ms' } },
    });
    const store = t.app.get(OutboxStore);
    const w = await verified(t, 'msg_r');

    expect(await w.claim()).toBe('claimed');
    // Slow store calls, so the renew (every 10ms) is still running when release() starts. A
    // release that didn't wait would delete by the old token and leave the renewed row.
    const real = store.exec.bind(store);

    store.exec = (async (fn: Parameters<typeof real>[0]) => {
      await Bun.sleep(25);

      return real(fn);
    }) as typeof store.exec;
    await Bun.sleep(15);
    await w.release();
    store.exec = real;
    expect(
      await t.sql`select * from bunavel_outbox_inbox where consumer = 'webhooks:p:claim'`,
    ).toHaveLength(0);
  });
});
