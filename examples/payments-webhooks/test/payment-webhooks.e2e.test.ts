import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { Sql } from 'bunavel/sql';
import { request } from 'bunavel/testing';
import { generateSecret } from 'bunavel/webhooks';
import { signWebhook } from 'bunavel/webhooks/testing';
import { PAYMENT_WINDOW_MINUTES } from '../src/orders/order-expiry.task';
import { OrdersService } from '../src/orders/orders.service';
import {
  ADDRESS,
  PG_URL,
  STAFF,
  WEBHOOK_SECRET,
  login,
  newCustomer,
  newProduct,
  sendPaymentEvent,
  startApp,
  type PaymentBody,
  type ProductBody,
  type TestApp,
} from './support/app';

type Order = { id: number; status: string; paidAt: string | null; totalCents: number };

describe.skipIf(!PG_URL)('payments confirmed by webhooks (TEST_PG_URL)', () => {
  let t: TestApp;
  let staff: string;

  beforeAll(async () => {
    t = await startApp('webhooks');
    staff = await login(t.app, STAFF.email, STAFF.password);
  });

  afterAll(() => t?.close());

  /** A customer with an order awaiting payment, and its started payment. */
  async function orderWithPayment() {
    const customer = await newCustomer(t.app);
    const product = await newProduct(t.app, staff, { priceCents: 2000, stock: 5 });

    await request(t.app)
      .put(`/cart/items/${product.id}`)
      .set('authorization', customer)
      .send({ quantity: 2 })
      .expect(200);
    const order = await request(t.app)
      .post('/orders/checkout')
      .set('authorization', customer)
      .send({ shippingAddress: ADDRESS })
      .expect(201)
      .json<Order>();
    const payment = await request(t.app)
      .post(`/orders/${order.id}/payment`)
      .set('authorization', customer)
      .expect(200)
      .json<PaymentBody>();
    const data = {
      paymentId: payment.providerPaymentId,
      amount: payment.amountCents,
      currency: payment.currency,
    };

    return { customer, product, order, payment, data };
  }

  const orderOf = (auth: string, id: number) =>
    request(t.app).get(`/orders/${id}`).set('authorization', auth).json<Order>();

  const paymentStatus = async (paymentId: string) => {
    const [row] = await t.app.get(Sql)<{ status: string }[]>`
      select status from payments where provider_payment_id = ${paymentId}`;

    return row!.status;
  };

  const eventsFor = async (paymentId: string) => {
    const [row] = await t.app.get(Sql)<{ n: number }[]>`
      select count(*)::int as n from payment_events where provider_payment_id = ${paymentId}`;

    return row!.n;
  };

  test('starting a payment is idempotent, and only for your own order', async () => {
    const { customer, order, payment } = await orderWithPayment();

    expect(payment).toMatchObject({ orderId: order.id, amountCents: 4499, status: 'pending' });
    expect(payment.checkoutUrl).toStartWith('https://pay.example.test/pay_');

    const again = await Promise.all(
      [1, 2, 3].map(() =>
        request(t.app)
          .post(`/orders/${order.id}/payment`)
          .set('authorization', customer)
          .json<PaymentBody>(),
      ),
    );

    expect(again.map((p) => p.providerPaymentId)).toEqual(Array(3).fill(payment.providerPaymentId));
    await request(t.app)
      .post(`/orders/${order.id}/payment`)
      .set('authorization', await newCustomer(t.app))
      .expect(404);
  });

  test('payment.succeeded marks the order paid', async () => {
    const { customer, order, data } = await orderWithPayment();

    await sendPaymentEvent(t.app, 'payment.succeeded', data).expect(204);

    const paid = await orderOf(customer, order.id);

    expect(paid.status).toBe('paid');
    expect(paid.paidAt).not.toBeNull();
    await request(t.app)
      .post(`/orders/${order.id}/payment`)
      .set('authorization', customer)
      .expect(409);
  });

  test('a redelivered webhook is acknowledged but processed once', async () => {
    const { data } = await orderWithPayment();
    const id = 'msg_redelivered_1';

    await sendPaymentEvent(t.app, 'payment.succeeded', data, { id }).expect(204);
    // Already processed: an empty 200, without running the handler.
    await sendPaymentEvent(t.app, 'payment.succeeded', data, { id }).expect(200);
    expect(await eventsFor(data.paymentId)).toBe(1);
  });

  test('copies arriving at the same moment are processed once', async () => {
    const { data } = await orderWithPayment();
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
  });

  test('refuses replays, wrong signatures and tampered bodies', async () => {
    const { customer, order, data } = await orderWithPayment();
    const tenMinutesAgo = new Date(Date.now() - 10 * 60 * 1000);

    await sendPaymentEvent(t.app, 'payment.succeeded', data, { timestamp: tenMinutesAgo }).expect(
      401,
    );
    await sendPaymentEvent(t.app, 'payment.succeeded', data, { secret: generateSecret() }).expect(
      401,
    );
    await request(t.app)
      .post('/webhooks/payments')
      .send({ type: 'payment.succeeded', data })
      .expect(401);

    // Signed correctly, then the body changed in transit.
    const { headers, body } = signWebhook({
      scheme: 'standard',
      secret: WEBHOOK_SECRET,
      payload: { type: 'payment.succeeded', data },
    });

    await request(t.app)
      .post('/webhooks/payments')
      .set(headers)
      .send(body.replace(`"amount":${data.amount}`, `"amount":${data.amount + 1}`))
      .expect(401);
    expect((await orderOf(customer, order.id)).status).toBe('awaiting_payment');
    expect(await eventsFor(data.paymentId)).toBe(0);
  });

  test('payment.failed cancels the order and puts the stock back', async () => {
    const { customer, product, order, data } = await orderWithPayment();

    await sendPaymentEvent(t.app, 'payment.failed', data).expect(204);
    expect((await orderOf(customer, order.id)).status).toBe('cancelled');
    expect((await request(t.app).get(`/products/${product.id}`).json<ProductBody>()).stock).toBe(5);
  });

  test('a late event for a settled payment changes nothing', async () => {
    const { customer, order, data } = await orderWithPayment();

    await sendPaymentEvent(t.app, 'payment.succeeded', data).expect(204);
    await sendPaymentEvent(t.app, 'payment.failed', data).expect(204);
    expect((await orderOf(customer, order.id)).status).toBe('paid');
  });

  test('an amount that does not match the order does not pay it', async () => {
    const { customer, order, data } = await orderWithPayment();

    await sendPaymentEvent(t.app, 'payment.succeeded', { ...data, amount: 1 }).expect(204);
    expect((await orderOf(customer, order.id)).status).toBe('awaiting_payment');

    expect(await paymentStatus(data.paymentId)).toBe('mismatch');
  });

  test('an unknown payment is not recorded, so the provider retries it', async () => {
    const data = { paymentId: 'pay_unknown', amount: 100, currency: 'USD' };

    await sendPaymentEvent(t.app, 'payment.succeeded', data, { id: 'msg_early_1' }).expect(404);
    // Not recorded as processed: the retry runs the handler again (and 404s again).
    await sendPaymentEvent(t.app, 'payment.succeeded', data, { id: 'msg_early_1' }).expect(404);
    expect(await eventsFor('pay_unknown')).toBe(0);
  });

  test('event types the app does not handle are acknowledged', async () => {
    await sendPaymentEvent(t.app, 'payment.created', {
      paymentId: 'pay_x',
      amount: 1,
      currency: 'USD',
    }).expect(204);
  });

  test('a payment for an order cancelled meanwhile is flagged for a refund', async () => {
    const { customer, order, data } = await orderWithPayment();

    await request(t.app)
      .post(`/orders/${order.id}/cancel`)
      .set('authorization', customer)
      .expect(200);
    await sendPaymentEvent(t.app, 'payment.succeeded', data).expect(204);
    expect((await orderOf(customer, order.id)).status).toBe('cancelled');
    expect(await paymentStatus(data.paymentId)).toBe('refund_due');
  });

  test('a success after a failure is flagged for a refund, not lost', async () => {
    const { customer, order, data } = await orderWithPayment();

    await sendPaymentEvent(t.app, 'payment.failed', data).expect(204);
    await sendPaymentEvent(t.app, 'payment.succeeded', data).expect(204);
    expect((await orderOf(customer, order.id)).status).toBe('cancelled');
    expect(await paymentStatus(data.paymentId)).toBe('refund_due');
  });

  test('orders unpaid after the payment window are cancelled and restocked', async () => {
    const { customer, product, order, data } = await orderWithPayment();

    await t.app.get(Sql)`
      update orders set created_at = now() - interval '31 minutes' where id = ${order.id}`;
    await t.app.get(OrdersService).expireUnpaid(PAYMENT_WINDOW_MINUTES);
    expect((await orderOf(customer, order.id)).status).toBe('cancelled');
    expect((await request(t.app).get(`/products/${product.id}`).json<ProductBody>()).stock).toBe(5);
    // The customer paid just too late: the payment is flagged for a refund.
    await sendPaymentEvent(t.app, 'payment.succeeded', data).expect(204);
    expect(await paymentStatus(data.paymentId)).toBe('refund_due');
  });
});
