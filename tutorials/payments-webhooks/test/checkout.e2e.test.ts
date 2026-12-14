import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { request } from 'bunavel/testing';
import {
  ADDRESS,
  PG_URL,
  STAFF,
  login,
  newCustomer,
  newProduct,
  startApp,
  type ProductBody,
  type TestApp,
} from './support/app';

type Order = {
  id: number;
  status: string;
  subtotalCents: number;
  shippingCents: number;
  totalCents: number;
  items: { productId: number; name: string; unitPriceCents: number; quantity: number }[];
};

describe.skipIf(!PG_URL)('cart and checkout (TEST_PG_URL)', () => {
  let t: TestApp;
  let staff: string;

  beforeAll(async () => {
    t = await startApp('checkout');
    staff = await login(t.app, STAFF.email, STAFF.password);
  });

  afterAll(() => t?.close());

  const addToCart = (auth: string, productId: number, quantity: number) =>
    request(t.app).put(`/cart/items/${productId}`).set('authorization', auth).send({ quantity });
  const checkout = (auth: string) =>
    request(t.app)
      .post('/orders/checkout')
      .set('authorization', auth)
      .send({ shippingAddress: ADDRESS });

  test('a cart becomes an order with integer totals and a shipping fee', async () => {
    const customer = await newCustomer(t.app);
    const mug = await newProduct(t.app, staff, { priceCents: 1250, stock: 10 });
    const tea = await newProduct(t.app, staff, { priceCents: 899, stock: 10 });

    await addToCart(customer, mug.id, 2).expect(200);
    const cart = await addToCart(customer, tea.id, 1).expect(200).json<{ subtotalCents: number }>();

    expect(cart.subtotalCents).toBe(2 * 1250 + 899);

    const order = await checkout(customer).expect(201).json<Order>();

    expect(order).toMatchObject({
      status: 'awaiting_payment',
      subtotalCents: 3399,
      shippingCents: 499, // under the 5000 cent free-shipping line
      totalCents: 3898,
    });
    expect(order.items).toEqual([
      { productId: mug.id, name: mug.name, unitPriceCents: 1250, quantity: 2 },
      { productId: tea.id, name: tea.name, unitPriceCents: 899, quantity: 1 },
    ]);
    await request(t.app)
      .get('/cart')
      .set('authorization', customer)
      .expect(200, { items: [], subtotalCents: 0, currency: 'USD' });
    expect((await request(t.app).get(`/products/${mug.id}`).json<ProductBody>()).stock).toBe(8);
  });

  test('an order keeps the price it was placed at', async () => {
    const customer = await newCustomer(t.app);
    const lamp = await newProduct(t.app, staff, { priceCents: 6000, stock: 3 });

    await addToCart(customer, lamp.id, 1).expect(200);
    const order = await checkout(customer).expect(201).json<Order>();

    await request(t.app)
      .patch(`/products/${lamp.id}`)
      .set('authorization', staff)
      .send({ priceCents: 9000 })
      .expect(200);

    const later = await request(t.app)
      .get(`/orders/${order.id}`)
      .set('authorization', customer)
      .json<Order>();

    expect(later.items[0]!.unitPriceCents).toBe(6000);
    expect(later.shippingCents).toBe(0);
  });

  test('refuses an empty cart, too little stock and inactive products', async () => {
    const customer = await newCustomer(t.app);

    await checkout(customer).expect(422);

    const rare = await newProduct(t.app, staff, { priceCents: 100, stock: 1 });

    await addToCart(customer, rare.id, 2).expect(200);
    await checkout(customer).expect(409);
    await addToCart(customer, rare.id, 1).expect(200);
    await request(t.app)
      .patch(`/products/${rare.id}`)
      .set('authorization', staff)
      .send({ active: false })
      .expect(200);
    await checkout(customer).expect(409);
  });

  test('concurrent checkouts never sell more than the stock', async () => {
    const lastOne = await newProduct(t.app, staff, { priceCents: 2500, stock: 1 });
    const customers = await Promise.all(Array.from({ length: 5 }, () => newCustomer(t.app)));

    for (const customer of customers) await addToCart(customer, lastOne.id, 1).expect(200);

    const statuses = await Promise.all(customers.map((c) => checkout(c).then((r) => r.status)));

    expect(statuses.sort()).toEqual([201, 409, 409, 409, 409]);
    expect((await request(t.app).get(`/products/${lastOne.id}`).json<ProductBody>()).stock).toBe(0);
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
    expect((await request(t.app).get(`/products/${kettle.id}`).json<ProductBody>()).stock).toBe(4);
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
});
