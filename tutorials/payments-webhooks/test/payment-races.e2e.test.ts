import { beforeAll, describe, expect, test } from 'bun:test';
import { SQL } from 'bun';
import { request } from 'bunavel/testing';
import { count, eq, inArray, sql } from 'drizzle-orm';
import { PAYMENT_WINDOW_MINUTES } from '../src/orders/order-expiry.task';
import { OrdersService } from '../src/orders/orders.service';
import { orders, paymentEvents } from '../src/database/schema';
import {
  ADDRESS,
  PG_URL,
  STAFF,
  login,
  newCustomer,
  newProduct,
  sendPaymentEvent,
  testApp,
  type PaymentBody,
  type ProductBody,
} from './support/app';
import { testDatabaseUrl } from './support/database';

type Order = { id: number; status: string };

/*
 * Payments and webhooks racing each other. Like test/races.e2e.test.ts, these commit for real:
 * the claims of in-flight webhooks and the row locks only exist between separate
 * transactions. The tables are emptied when the file ends.
 */
describe.skipIf(!PG_URL)('concurrent payments and webhooks (TEST_PG_URL)', () => {
  const t = testApp({ rollback: false });
  let staff: string;

  beforeAll(async () => {
    staff = await login(t.app, STAFF.email, STAFF.password);
  });

  /** A new customer's order for one unit of each product, awaiting payment. */
  async function placeOrder(...productIds: number[]) {
    const customer = await newCustomer(t.app);

    for (const id of productIds) {
      await request(t.app)
        .put(`/cart/items/${id}`)
        .set('authorization', customer)
        .send({ quantity: 1 })
        .expect(200);
    }

    const order = await request(t.app)
      .post('/orders/checkout')
      .set('authorization', customer)
      .send({ shippingAddress: ADDRESS })
      .expect(201)
      .json<Order>();

    return { customer, order };
  }

  async function startPayment(customer: string, orderId: number) {
    const payment = await request(t.app)
      .post(`/orders/${orderId}/payment`)
      .set('authorization', customer)
      .expect(200)
      .json<PaymentBody>();

    return { paymentId: payment.providerPaymentId, amount: payment.amountCents, currency: 'USD' };
  }

  const eventsFor = async (paymentId: string) => {
    const [row] = await t.db
      .select({ n: count() })
      .from(paymentEvents)
      .where(eq(paymentEvents.providerPaymentId, paymentId));

    return row!.n;
  };

  const backdate = (ids: number[]) =>
    t.db
      .update(orders)
      .set({ createdAt: sql`now() - interval '31 minutes'` })
      .where(inArray(orders.id, ids));

  const statusOf = async (id: number) =>
    (await t.db.select({ status: orders.status }).from(orders).where(eq(orders.id, id)))[0]!.status;

  const stockOf = async (id: number) =>
    (await request(t.app).get(`/products/${id}`).json<ProductBody>()).stock;

  test('starting a payment three times at once creates one payment', async () => {
    const product = await newProduct(t.app, staff, { priceCents: 2000, stock: 5 });
    const { customer, order } = await placeOrder(product.id);
    const started = await Promise.all(
      [1, 2, 3].map(() =>
        request(t.app)
          .post(`/orders/${order.id}/payment`)
          .set('authorization', customer)
          .json<PaymentBody>(),
      ),
    );

    expect(new Set(started.map((p) => p.providerPaymentId)).size).toBe(1);
  });

  test('a redelivered webhook is acknowledged but processed once', async () => {
    const product = await newProduct(t.app, staff, { priceCents: 2000, stock: 5 });
    const { customer, order } = await placeOrder(product.id);
    const data = await startPayment(customer, order.id);
    const id = 'msg_redelivered_1';

    await sendPaymentEvent(t.app, 'payment.succeeded', data, { id }).expect(204);
    // Already processed: an empty 200, without running the handler.
    await sendPaymentEvent(t.app, 'payment.succeeded', data, { id }).expect(200);
    expect(await eventsFor(data.paymentId)).toBe(1);
  });

  test('copies arriving at the same moment are processed once', async () => {
    const product = await newProduct(t.app, staff, { priceCents: 2000, stock: 5 });
    const { customer, order } = await placeOrder(product.id);
    const data = await startPayment(customer, order.id);
    const statuses = await Promise.all(
      Array.from({ length: 5 }, () =>
        sendPaymentEvent(t.app, 'payment.succeeded', data, { id: 'msg_burst_1' }).then(
          (res) => res.status,
        ),
      ),
    );

    // One runs (204); copies get 200 (already done) or 409 (in progress, retry later).
    expect(statuses.filter((s) => s === 204)).toHaveLength(1);
    expect(statuses.every((s) => [200, 204, 409].includes(s))).toBe(true);
    expect(await eventsFor(data.paymentId)).toBe(1);
    expect(await statusOf(order.id)).toBe('paid');
  });

  test('the expiry skips an order someone else holds, without waiting for it', async () => {
    const product = await newProduct(t.app, staff, { priceCents: 1000, stock: 5 });
    const held = await placeOrder(product.id);
    const free = await placeOrder(product.id);

    await backdate([held.order.id, free.order.id]);

    // Another connection locks one order, as a webhook in progress would.
    const other = new SQL(await testDatabaseUrl(), { max: 1 });

    try {
      await other.begin(async (tx) => {
        await tx`select id from orders where id = ${held.order.id} for update`;
        // Done while the lock is held: `skip locked` passed over it.
        expect(await t.app.get(OrdersService).expireUnpaid(PAYMENT_WINDOW_MINUTES)).toBe(1);
      });
    } finally {
      await other.close();
    }

    expect(await statusOf(free.order.id)).toBe('cancelled');
    expect(await statusOf(held.order.id)).toBe('awaiting_payment');
    // The next run takes it.
    expect(await t.app.get(OrdersService).expireUnpaid(PAYMENT_WINDOW_MINUTES)).toBe(1);
    expect(await stockOf(product.id)).toBe(5);
  });

  test('the expiry, checkouts and webhooks on the same products never deadlock', async () => {
    const [a, b] = [
      await newProduct(t.app, staff, { priceCents: 1000, stock: 20 }),
      await newProduct(t.app, staff, { priceCents: 1000, stock: 20 }),
    ];
    const expired = await Promise.all([1, 2, 3].map(() => placeOrder(b.id, a.id)));
    const paying = await placeOrder(a.id, b.id);
    const data = await startPayment(paying.customer, paying.order.id);

    await backdate(expired.map((e) => e.order.id));

    // New carts, ready to check out while the expiry and a webhook run.
    const buyers = await Promise.all([1, 2, 3].map(() => newCustomer(t.app)));

    for (const buyer of buyers) {
      for (const id of [b.id, a.id]) {
        await request(t.app)
          .put(`/cart/items/${id}`)
          .set('authorization', buyer)
          .send({ quantity: 1 })
          .expect(200);
      }
    }

    const [cancelled, webhook, ...checkouts] = await Promise.all([
      t.app.get(OrdersService).expireUnpaid(PAYMENT_WINDOW_MINUTES),
      sendPaymentEvent(t.app, 'payment.failed', data).then((r) => r.status),
      ...buyers.map((buyer) =>
        request(t.app)
          .post('/orders/checkout')
          .set('authorization', buyer)
          .send({ shippingAddress: ADDRESS })
          .then((r) => r.status),
      ),
    ]);

    expect(cancelled).toBe(3);
    expect(webhook).toBe(204);
    expect(checkouts).toEqual([201, 201, 201]);
    // 20, less 3 expired (back), 1 failed payment (back) and 3 new orders.
    expect([await stockOf(a.id), await stockOf(b.id)]).toEqual([17, 17]);
  });
});
