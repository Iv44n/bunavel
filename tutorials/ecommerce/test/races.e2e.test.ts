import { beforeAll, describe, expect, test } from 'bun:test';
import { request } from 'bunavel/testing';
import {
  ADDRESS,
  PG_URL,
  STAFF,
  login,
  newCustomer,
  newProduct,
  testApp,
  type ProductBody,
} from './support/app';

type Order = { id: number; items: { productId: number }[] };

/*
 * Requests that race each other. They can't share one rolled-back transaction: the row locks
 * they test only exist between separate transactions on separate connections. So these
 * commit for real, and the tables are emptied when the file ends.
 */
describe.skipIf(!PG_URL)('concurrent requests (TEST_PG_URL)', () => {
  const t = testApp({ rollback: false });
  let staff: string;

  beforeAll(async () => {
    staff = await login(t.app, STAFF.email, STAFF.password);
  });

  const addToCart = (auth: string, productId: number, quantity: number) =>
    request(t.app).put(`/cart/items/${productId}`).set('authorization', auth).send({ quantity });
  const checkout = (auth: string) =>
    request(t.app)
      .post('/orders/checkout')
      .set('authorization', auth)
      .send({ shippingAddress: ADDRESS });
  const stockOf = async (id: number) =>
    (await request(t.app).get(`/products/${id}`).json<ProductBody>()).stock;

  test('concurrent checkouts never sell more than the stock', async () => {
    const lastOne = await newProduct(t.app, staff, { priceCents: 2500, stock: 1 });
    const customers = await Promise.all(Array.from({ length: 5 }, () => newCustomer(t.app)));

    for (const customer of customers) await addToCart(customer, lastOne.id, 1).expect(200);

    const statuses = await Promise.all(customers.map((c) => checkout(c).then((r) => r.status)));

    expect(statuses.sort()).toEqual([201, 409, 409, 409, 409]);
    expect(await stockOf(lastOne.id)).toBe(0);
  });

  test('checkouts of the same products in any order never deadlock', async () => {
    const [a, b] = [
      await newProduct(t.app, staff, { priceCents: 100, stock: 10 }),
      await newProduct(t.app, staff, { priceCents: 100, stock: 10 }),
    ];
    const customers = await Promise.all(Array.from({ length: 6 }, () => newCustomer(t.app)));

    // Half add a then b, half b then a: the locks are still taken in product id order.
    for (const [i, customer] of customers.entries()) {
      for (const product of i % 2 ? [a, b] : [b, a])
        await addToCart(customer, product.id, 1).expect(200);
    }

    const statuses = await Promise.all(customers.map((c) => checkout(c).then((r) => r.status)));

    expect(statuses).toEqual(Array(6).fill(201));
    expect([await stockOf(a.id), await stockOf(b.id)]).toEqual([4, 4]);
  });

  test('one customer checking out three times at once gets one order', async () => {
    const customer = await newCustomer(t.app);
    const kettle = await newProduct(t.app, staff, { priceCents: 3000, stock: 5 });

    await addToCart(customer, kettle.id, 1).expect(200);

    const statuses = await Promise.all(
      [1, 2, 3].map(() => checkout(customer).then((r) => r.status)),
    );

    // The first takes the cart; the others wait for it, then find the cart empty.
    expect(statuses.sort()).toEqual([201, 422, 422]);
    expect(await request(t.app).get('/orders').set('authorization', customer).json()).toHaveLength(
      1,
    );
    expect(await stockOf(kettle.id)).toBe(4);
  });

  test('a cart change made during a checkout is never lost', async () => {
    const customer = await newCustomer(t.app);
    const [first, second] = [
      await newProduct(t.app, staff, { priceCents: 100, stock: 5 }),
      await newProduct(t.app, staff, { priceCents: 200, stock: 5 }),
    ];

    await addToCart(customer, first.id, 1).expect(200);

    const [order] = await Promise.all([
      checkout(customer).expect(201).json<Order>(),
      addToCart(customer, second.id, 1).expect(200),
    ]);
    const cart = await request(t.app)
      .get('/cart')
      .set('authorization', customer)
      .json<{ items: { productId: number }[] }>();
    const ordered = order.items.some((i) => i.productId === second.id);
    const stillInCart = cart.items.some((i) => i.productId === second.id);

    // Either the checkout ran after the change and ordered it, or before it and left it.
    expect(ordered !== stillInCart).toBe(true);
  });

  test('a cart holds at most 50 products, even when added at once', async () => {
    const customer = await newCustomer(t.app);
    const products = [];

    for (let i = 0; i < 52; i++)
      products.push(await newProduct(t.app, staff, { priceCents: 1, stock: 1 }));

    for (const p of products.slice(0, 48)) await addToCart(customer, p.id, 1).expect(200);

    // 48 lines, then four new products at once: only two fit.
    const statuses = await Promise.all(
      products.slice(48).map((p) => addToCart(customer, p.id, 1).then((r) => r.status)),
    );

    expect(statuses.sort()).toEqual([200, 200, 422, 422]);

    const cart = await request(t.app)
      .get('/cart')
      .set('authorization', customer)
      .json<{ items: unknown[] }>();

    expect(cart.items).toHaveLength(50);
  });

  test('stock adjustments sent at once never go below zero', async () => {
    const pen = await newProduct(t.app, staff, { priceCents: 200, stock: 5 });
    const adjust = (delta: number) =>
      request(t.app)
        .post(`/products/${pen.id}/stock`)
        .set('authorization', staff)
        .send({ delta })
        .then((res) => res.status);
    const statuses = await Promise.all([adjust(-3), adjust(-3), adjust(-3)]);

    expect(statuses.sort()).toEqual([200, 409, 409]);
    expect(await stockOf(pen.id)).toBe(2);
  });

  test('concurrent cancels restock once', async () => {
    const customer = await newCustomer(t.app);
    const product = await newProduct(t.app, staff, { priceCents: 1000, stock: 5 });

    await addToCart(customer, product.id, 2).expect(200);
    const order = await checkout(customer).expect(201).json<Order>();
    const cancel = () =>
      request(t.app)
        .post(`/orders/${order.id}/cancel`)
        .set('authorization', customer)
        .then((res) => res.status);

    expect((await Promise.all([cancel(), cancel(), cancel()])).sort()).toEqual([200, 409, 409]);
    expect(await stockOf(product.id)).toBe(5);
  });
});
