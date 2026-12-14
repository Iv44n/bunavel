import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { Sql } from 'bunavel/sql';
import { Test, type TestingModule, request } from 'bunavel/testing';
import { Webhooks } from 'bunavel/webhooks';
import { FakeWebhookReceiver, signWebhook } from 'bunavel/webhooks/testing';
import { AppModule } from '../src/app.module';
import type { Order } from '../src/orders/interfaces/order.interface';

const PAYMENTS_SECRET = 'whsec_c2FtcGxlLTQ3LXBheW1lbnRzLXNlY3JldA==';

interface Delivery {
  id: string;
  messageId: string;
  type: string;
  status: string;
  attempts: number;
  lastStatusCode?: number;
}

/** Deliveries and relays run in the background: poll until the condition holds. */
async function eventually<T>(read: () => T | Promise<T>, done: (value: T) => boolean): Promise<T> {
  for (let i = 0; i < 150; i++) {
    const value = await read();

    if (done(value)) return value;

    await Bun.sleep(40);
  }

  throw new Error('timed out waiting for a webhook');
}

/**
 * The whole app against one database, through the real HTTP transport: the partner is a
 * FakeWebhookReceiver listening on a local port (development allows http and loopback).
 */
export function shopSuite(label: string, databaseUrl: () => string) {
  describe(`webhooks on ${label}`, () => {
    const partner = new FakeWebhookReceiver();
    const tenant = 'partner-1';
    let app: TestingModule;
    let secret: string;

    const deliveries = () =>
      request(app).get(`/partners/${tenant}/deliveries`).expect(200).json<Delivery[]>();

    const placeOrder = () =>
      request(app)
        .post('/orders')
        .send({ partnerId: tenant, item: 'Kettle' })
        .expect(201)
        .json<Order>();

    const payment = (orderId: string, options: { id?: string; timestamp?: number } = {}) =>
      signWebhook({
        scheme: 'standard',
        secret: PAYMENTS_SECRET,
        id: options.id,
        timestamp: options.timestamp,
        payload: {
          type: 'payment.succeeded',
          timestamp: new Date().toISOString(),
          data: { paymentId: 'pay_1', orderId, amount: 4200 },
        },
      });

    const saved = {
      DATABASE_URL: process.env.DATABASE_URL,
      PAYMENTS_WEBHOOK_SECRET: process.env.PAYMENTS_WEBHOOK_SECRET,
    };

    beforeAll(async () => {
      process.env.DATABASE_URL = databaseUrl();
      delete process.env.PAYMENTS_WEBHOOK_SECRET;
      app = await Test.createTestingModule(AppModule).compile();
      await app.init();

      const endpoint = await request(app)
        .post(`/partners/${tenant}/endpoints`)
        .send({ url: partner.listen('/hooks'), eventTypes: ['*'] })
        .expect(201)
        .json<{ secret: string }>();

      secret = endpoint.secret;
    });

    afterAll(async () => {
      await app?.close();
      await partner.close();

      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    });

    test('subscribing returns a whsec_ secret, shown once', () => {
      expect(secret).toStartWith('whsec_');
    });

    test('a cloud metadata URL is refused when saved', async () => {
      await request(app)
        .post(`/partners/${tenant}/endpoints`)
        .send({ url: 'http://169.254.169.254/latest', eventTypes: ['order.shipped'] })
        .expect(400);
    });

    test('shipping an order sends a signed order.shipped webhook after commit', async () => {
      const order = await placeOrder();

      await request(app).post(`/orders/${order.id}/ship`).expect(200);

      const [sent] = await eventually(
        () => partner.ofType('order.shipped'),
        (s) => s.length > 0,
      );

      expect(sent!.data).toEqual({ ...order, status: 'shipped' });
      expect(sent!.isSignedWith(secret)).toBe(true);
      expect(sent!.headers['user-agent']).toBe('bunavel-webhooks/1');

      const log = await eventually(deliveries, (d) => d.some((x) => x.status === 'succeeded'));

      expect(log[0]).toMatchObject({ messageId: sent!.id, type: 'order.shipped', attempts: 1 });
    });

    test('a webhook dispatched in a rolled-back transaction is never sent', async () => {
      const sql = app.get(Sql);
      const webhooks = app.get(Webhooks);
      const id = `msg_rollback_${crypto.randomUUID()}`;

      const rolledBack = sql.begin(async (tx) => {
        await webhooks.dispatch(tx, { id, type: 'order.shipped', tenant, data: { id: 'x' } });
        throw new Error('the order update failed');
      });

      await expect(rolledBack).rejects.toThrow('the order update failed');

      // A committed message dispatched afterwards is delivered, so the rolled-back one had its
      // chance: the relay and the worker have run past it.
      const order = await placeOrder();

      await request(app).post(`/orders/${order.id}/ship`).expect(200);
      await eventually(
        () => partner.ofType('order.shipped'),
        (s) => s.some((x) => (x.data as Order).id === order.id),
      );
      expect(partner.sent.some((s) => s.id === id)).toBe(false);
      expect((await deliveries()).some((d) => d.messageId === id)).toBe(false);
    });

    test('shipping twice, or an unknown order, is refused without a second webhook', async () => {
      const order = await placeOrder();

      await request(app).post(`/orders/${order.id}/ship`).expect(200);
      await eventually(
        () => partner.ofType('order.shipped'),
        (s) => s.some((x) => (x.data as Order).id === order.id),
      );

      await request(app).post(`/orders/${order.id}/ship`).expect(409);
      await request(app).post('/orders/ord_missing/ship').expect(404);
      await Bun.sleep(200);
      expect(
        partner.ofType('order.shipped').filter((s) => (s.data as Order).id === order.id),
      ).toHaveLength(1);
    });

    test('a failed delivery is retried later, and can be replayed by hand', async () => {
      partner.respondWith(500);

      const order = await placeOrder();

      await request(app).post(`/orders/${order.id}/ship`).expect(200);

      const failed = await eventually(deliveries, (d) => d[0]?.lastStatusCode === 500);

      expect(failed[0]).toMatchObject({ status: 'pending', attempts: 1 });

      await request(app)
        .post(`/partners/${tenant}/deliveries/${failed[0]!.id}/retry`)
        .expect(202, { requeued: 1 });

      const done = await eventually(deliveries, (d) => d[0]?.status === 'succeeded');
      const copies = partner.sent.filter((s) => s.id === done[0]!.messageId);

      expect(copies).toHaveLength(2); // the same webhook-id both times
    });

    test("another tenant can't see, replay or delete this tenant's webhooks", async () => {
      const other = '/partners/someone-else';
      const [delivery] = await deliveries();
      const [endpoint] = await request(app)
        .get(`/partners/${tenant}/endpoints`)
        .expect(200)
        .json<Array<{ id: string }>>();

      expect(await request(app).get(`${other}/endpoints`).expect(200).json()).toEqual([]);
      expect(await request(app).get(`${other}/deliveries`).expect(200).json()).toEqual([]);
      await request(app).get(`${other}/deliveries/${delivery!.id}`).expect(404);
      await request(app).post(`${other}/deliveries/${delivery!.id}/retry`).expect(404);
      await request(app).delete(`${other}/endpoints/${endpoint!.id}`).expect(404);

      // Still there for its owner.
      await request(app).get(`/partners/${tenant}/deliveries/${delivery!.id}`).expect(200);
      expect(await request(app).get(`/partners/${tenant}/endpoints`).json()).toHaveLength(1);
    });

    test('a verified payment webhook marks the order paid exactly once', async () => {
      const order = await placeOrder();
      const signed = payment(order.id, { id: 'evt_payment_1' });

      await request(app)
        .post('/webhooks/payments')
        .set(signed.headers)
        .send(signed.body)
        .expect(200, { received: true });
      expect(await request(app).get(`/orders/${order.id}`).json<Order>()).toMatchObject({
        status: 'paid',
        paymentId: 'pay_1',
      });

      // The provider retries: the copy gets an empty 200, without running the handler again.
      await request(app)
        .post('/webhooks/payments')
        .set(signed.headers)
        .send(signed.body)
        .expect(200, '');

      await eventually(
        () => partner.ofType('order.paid'),
        (s) => s.length > 0,
      );
      await Bun.sleep(200);
      expect(partner.ofType('order.paid')).toHaveLength(1);
    });

    test('a bad signature or a replayed old request gets a 401', async () => {
      const order = await placeOrder();
      const forged = payment(order.id);

      forged.headers['webhook-signature'] = 'v1,AAAA';
      await request(app)
        .post('/webhooks/payments')
        .set(forged.headers)
        .send(forged.body)
        .expect(401);

      const old = payment(order.id, { timestamp: Date.now() - 10 * 60_000 });

      await request(app).post('/webhooks/payments').set(old.headers).send(old.body).expect(401);
      expect((await request(app).get(`/orders/${order.id}`).json<Order>()).status).toBe('placed');
    });
  });
}
