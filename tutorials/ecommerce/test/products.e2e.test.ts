import { beforeAll, describe, expect, test } from 'bun:test';
import { request } from 'bunavel/testing';
import {
  PG_URL,
  STAFF,
  login,
  newCustomer,
  newProduct,
  testApp,
  type ProductBody,
} from './support/app';

describe.skipIf(!PG_URL)('catalog (TEST_PG_URL)', () => {
  const t = testApp();
  let staff: string;
  let customer: string;

  // Outside the tests' transactions: the accounts stay for every test in the file.
  beforeAll(async () => {
    staff = await login(t.app, STAFF.email, STAFF.password);
    customer = await newCustomer(t.app);
  });

  test('staff create and update products; anyone can browse them', async () => {
    const mug = await newProduct(t.app, staff, { priceCents: 1250, stock: 10, name: 'Mug' });

    expect(mug).toMatchObject({ name: 'Mug', priceCents: 1250, stock: 10, active: true });

    await request(t.app)
      .patch(`/products/${mug.id}`)
      .set('authorization', staff)
      .send({ priceCents: 1400 })
      .expect(200, { ...mug, priceCents: 1400 });
    await request(t.app)
      .get(`/products/${mug.id}`)
      .expect(200, { ...mug, priceCents: 1400 });
  });

  test('customers and anonymous users cannot manage the catalog', async () => {
    const body = { sku: 'NOPE-1', name: 'Nope', priceCents: 100 };

    await request(t.app).post('/products').send(body).expect(401);
    await request(t.app).post('/products').set('authorization', customer).send(body).expect(403);
  });

  test('prices must be integer cents', async () => {
    await request(t.app)
      .post('/products')
      .set('authorization', staff)
      .send({ sku: 'FLOAT-1', name: 'Float', priceCents: 19.99 })
      .expect(400);
  });

  test('inactive products are hidden from customers but not from staff', async () => {
    const old = await newProduct(t.app, staff, { priceCents: 500, stock: 1 });

    await request(t.app)
      .patch(`/products/${old.id}`)
      .set('authorization', staff)
      .send({ active: false })
      .expect(200);
    await request(t.app).get(`/products/${old.id}`).expect(404);

    const forCustomer = await request(t.app).get('/products').json<ProductBody[]>();
    const forStaff = await request(t.app)
      .get('/products')
      .set('authorization', staff)
      .json<ProductBody[]>();

    expect(forCustomer.map((p) => p.id)).not.toContain(old.id);
    expect(forStaff.map((p) => p.id)).toContain(old.id);
  });

  test('a SKU can only be used once', async () => {
    const body = { sku: 'MUG-01', name: 'Mug', priceCents: 1250 };

    await request(t.app).post('/products').set('authorization', staff).send(body).expect(201);
    await request(t.app).post('/products').set('authorization', staff).send(body).expect(409);
  });

  test('stock adjustments never take the stock below zero', async () => {
    const pen = await newProduct(t.app, staff, { priceCents: 200, stock: 5 });
    const adjust = (delta: number) =>
      request(t.app).post(`/products/${pen.id}/stock`).set('authorization', staff).send({ delta });

    await adjust(-3).expect(200);
    await adjust(-3).expect(409);
    await adjust(10).expect(200);
    expect((await request(t.app).get(`/products/${pen.id}`).json<ProductBody>()).stock).toBe(12);
  });

  test('every test starts from the same data: the products made above are gone', async () => {
    expect(await request(t.app).get('/products').set('authorization', staff).json()).toEqual([]);
  });
});
