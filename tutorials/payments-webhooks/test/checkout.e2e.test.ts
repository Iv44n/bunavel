import { beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { request } from 'bunavel/testing';
import { eq, sql } from 'drizzle-orm';
import { orders } from '../src/database/schema';
import type { Product } from '../src/products/interfaces/product.interface';
import { ProductsService } from '../src/products/products.service';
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

type Order = {
  id: number;
  status: string;
  subtotalCents: number;
  shippingCents: number;
  totalCents: number;
  items: { productId: number; name: string; unitPriceCents: number; quantity: number }[];
};

describe.skipIf(!PG_URL)('cart and checkout (TEST_PG_URL)', () => {
  const t = testApp(); // each test rolls back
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

    // Stored as a JSON object (not a JSON string), so SQL can read into it.
    const [stored] = await t.db
      .select({ city: sql<string>`${orders.shippingAddress} ->> 'city'` })
      .from(orders)
      .where(eq(orders.id, order.id));

    expect(stored).toEqual({ city: 'London' });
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

  test('a refused checkout changes nothing: the stock taken so far goes back', async () => {
    const customer = await newCustomer(t.app);
    const plenty = await newProduct(t.app, staff, { priceCents: 100, stock: 10 });
    const scarce = await newProduct(t.app, staff, { priceCents: 100, stock: 1 });

    await addToCart(customer, plenty.id, 3).expect(200);
    await addToCart(customer, scarce.id, 2).expect(200);
    // The plenty line is taken first (product id order), then the scarce one fails.
    await checkout(customer).expect(409);
    expect((await request(t.app).get(`/products/${plenty.id}`).json<ProductBody>()).stock).toBe(10);
    expect(await request(t.app).get('/cart').set('authorization', customer).json()).toMatchObject({
      subtotalCents: 500,
    });
  });

  test('a constraint the app missed answers 4xx, not 500', async () => {
    const customer = await newCustomer(t.app);
    // Skip the service's own "product exists" check, so only the foreign key is left.
    const check = spyOn(ProductsService.prototype, 'findOne').mockResolvedValueOnce({} as Product);

    try {
      await addToCart(customer, 999_999, 1).expect(422, {
        statusCode: 422,
        message: 'Related record not found',
      });
    } finally {
      check.mockRestore();
    }
  });
});
