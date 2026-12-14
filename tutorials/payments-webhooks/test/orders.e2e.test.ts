import { beforeAll, describe, expect, test } from 'bun:test';
import { request } from 'bunavel/testing';
import {
  ADDRESS,
  PG_URL,
  STAFF,
  login,
  newCustomer,
  newProduct,
  payOrder,
  testApp,
  type ProductBody,
} from './support/app';

type Order = { id: number; status: string; carrier: string | null; trackingNumber: string | null };

describe.skipIf(!PG_URL)('cancellations and shipping (TEST_PG_URL)', () => {
  const t = testApp();
  let staff: string;

  beforeAll(async () => {
    staff = await login(t.app, STAFF.email, STAFF.password);
  });

  /** A new customer with one placed order for `quantity` of a new product. */
  async function placeOrder(quantity = 2) {
    const customer = await newCustomer(t.app);
    const product = await newProduct(t.app, staff, { priceCents: 1000, stock: 5 });

    await request(t.app)
      .put(`/cart/items/${product.id}`)
      .set('authorization', customer)
      .send({ quantity })
      .expect(200);
    const order = await request(t.app)
      .post('/orders/checkout')
      .set('authorization', customer)
      .send({ shippingAddress: ADDRESS })
      .expect(201)
      .json<Order>();

    return { customer, product, order };
  }

  const stockOf = async (id: number) =>
    (await request(t.app).get(`/products/${id}`).json<ProductBody>()).stock;

  test('a customer cancels their order and the stock comes back', async () => {
    const { customer, product, order } = await placeOrder(2);

    expect(await stockOf(product.id)).toBe(3);
    const cancelled = await request(t.app)
      .post(`/orders/${order.id}/cancel`)
      .set('authorization', customer)
      .expect(200)
      .json<Order>();

    expect(cancelled.status).toBe('cancelled');
    expect(await stockOf(product.id)).toBe(5);
    // A second cancel must not restock twice.
    await request(t.app)
      .post(`/orders/${order.id}/cancel`)
      .set('authorization', customer)
      .expect(409);
    expect(await stockOf(product.id)).toBe(5);
  });

  test('a cancel restocks each product by its own quantity, and nothing else', async () => {
    const customer = await newCustomer(t.app);
    const [mug, tea, bystander] = [
      await newProduct(t.app, staff, { priceCents: 1000, stock: 10 }),
      await newProduct(t.app, staff, { priceCents: 500, stock: 10 }),
      await newProduct(t.app, staff, { priceCents: 100, stock: 10 }),
    ];

    for (const [product, quantity] of [
      [mug, 3],
      [tea, 1],
    ] as const) {
      await request(t.app)
        .put(`/cart/items/${product.id}`)
        .set('authorization', customer)
        .send({ quantity })
        .expect(200);
    }

    const order = await request(t.app)
      .post('/orders/checkout')
      .set('authorization', customer)
      .send({ shippingAddress: ADDRESS })
      .expect(201)
      .json<Order>();

    expect([await stockOf(mug.id), await stockOf(tea.id)]).toEqual([7, 9]);
    await request(t.app)
      .post(`/orders/${order.id}/cancel`)
      .set('authorization', customer)
      .expect(200);
    expect([await stockOf(mug.id), await stockOf(tea.id), await stockOf(bystander.id)]).toEqual([
      10, 10, 10,
    ]);
  });

  test('customers only see and cancel their own orders', async () => {
    const { order } = await placeOrder();
    const other = await newCustomer(t.app);

    await request(t.app).get(`/orders/${order.id}`).set('authorization', other).expect(404);
    await request(t.app).post(`/orders/${order.id}/cancel`).set('authorization', other).expect(404);
    expect(
      await request(t.app).get('/orders').set('authorization', other).expect(200).json(),
    ).toEqual([]);

    const all = await request(t.app).get('/orders').set('authorization', staff).json<Order[]>();

    expect(all.map((o) => o.id)).toContain(order.id);
  });

  test('staff ship a paid order; a paid order cannot be cancelled', async () => {
    const { customer, order } = await placeOrder();
    const ship = { carrier: 'UPS', trackingNumber: '1Z999AA10123456784' };

    await request(t.app)
      .post(`/orders/${order.id}/ship`)
      .set('authorization', staff)
      .send(ship)
      .expect(409); // not paid yet
    await payOrder(t.app, customer, order.id);
    await request(t.app)
      .post(`/orders/${order.id}/cancel`)
      .set('authorization', customer)
      .expect(409);

    await request(t.app)
      .post(`/orders/${order.id}/ship`)
      .set('authorization', customer)
      .send(ship)
      .expect(403);

    const shipped = await request(t.app)
      .post(`/orders/${order.id}/ship`)
      .set('authorization', staff)
      .send(ship)
      .expect(200)
      .json<Order>();

    expect(shipped).toMatchObject({ status: 'shipped', ...ship });
    await request(t.app).post(`/orders/${order.id}/cancel`).set('authorization', staff).expect(409);
    await request(t.app)
      .post(`/orders/${order.id}/ship`)
      .set('authorization', staff)
      .send(ship)
      .expect(409);

    const list = await request(t.app)
      .get('/orders')
      .query({ status: 'shipped' })
      .set('authorization', staff)
      .json<Order[]>();

    expect(list.every((o) => o.status === 'shipped')).toBe(true);
    expect(list.map((o) => o.id)).toContain(order.id);
  });

  test('a cancelled order cannot be shipped', async () => {
    const { customer, order } = await placeOrder();

    await request(t.app)
      .post(`/orders/${order.id}/cancel`)
      .set('authorization', customer)
      .expect(200);
    await request(t.app)
      .post(`/orders/${order.id}/ship`)
      .set('authorization', staff)
      .send({ carrier: 'UPS', trackingNumber: 'X1' })
      .expect(409);
  });
});
