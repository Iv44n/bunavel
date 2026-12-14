import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { Bunavel, type Application } from 'bunavel';
import { getConnectionToken } from 'bunavel/mongoose';
import { request } from 'bunavel/testing';
import type { Connection } from 'mongoose';
import { AppModule, configureApp } from '../src/app.module';

/*
 * Against a real MongoDB (TEST_MONGO_URL). The run gets a database of its own,
 * tutorial_crud_mongodb_<random>, dropped at the end.
 */
const MONGO_URL = process.env.TEST_MONGO_URL;

interface Product {
  id: string;
  name: string;
  sku: string;
  price: number;
  category: string;
  tags: string[];
  stock: number;
  createdAt: string;
  updatedAt: string;
}

interface Page {
  items: Product[];
  total: number;
  page: number;
  limit: number;
  pages: number;
}

const headphones = {
  name: 'Studio Headphones',
  sku: 'aud-100',
  price: 12_900,
  category: 'Audio',
  tags: ['wired'],
  stock: 4,
};

describe.skipIf(!MONGO_URL)('products API on MongoDB (TEST_MONGO_URL)', () => {
  let app: Application;
  const saved = process.env.MONGO_URL;

  beforeAll(async () => {
    const url = new URL(MONGO_URL!);

    url.pathname = `/tutorial_crud_mongodb_${Bun.randomUUIDv7().replaceAll('-', '').slice(-10)}`;
    process.env.MONGO_URL = url.href;
    app = configureApp(await Bunavel.create(AppModule));
    await app.init();
  });

  afterAll(async () => {
    await app?.get<Connection>(getConnectionToken()).dropDatabase();
    await app?.close();

    if (saved === undefined) delete process.env.MONGO_URL;
    else process.env.MONGO_URL = saved;
  });

  const create = (body: Record<string, unknown>) =>
    request(app).post('/products').send(body).expect(201).json<Product>();

  test('creates, reads, updates and deletes a product', async () => {
    const res = await request(app).post('/products').send(headphones).expect(201);
    const product = res.body as Product;

    expect(res.headers.get('location')).toBe(`/products/${product.id}`);
    expect(product).toMatchObject({
      ...headphones,
      sku: 'AUD-100', // the schema uppercases it
      category: 'audio', // and lowercases this
      description: '',
    });
    expect(product).not.toHaveProperty('_id');
    await request(app).get(`/products/${product.id}`).expect(200, product);

    const updated = await request(app)
      .patch(`/products/${product.id}`)
      .send({ price: 9900 })
      .expect(200)
      .json<Product>();

    // Only what was sent changes: stock and tags keep their values.
    expect(updated).toMatchObject({
      price: 9900,
      stock: 4,
      tags: ['wired'],
      name: headphones.name,
    });
    expect(Date.parse(updated.updatedAt)).toBeGreaterThanOrEqual(Date.parse(product.updatedAt));
    await request(app).delete(`/products/${product.id}`).expect(204);
    await request(app).get(`/products/${product.id}`).expect(404);
    await request(app).delete(`/products/${product.id}`).expect(404);
  });

  test('the SKU is unique: 409, also on update', async () => {
    await create({ ...headphones, sku: 'DUP-1' });

    const other = await create({ ...headphones, sku: 'DUP-2' });
    const res = await request(app)
      .post('/products')
      .send({ ...headphones, sku: 'dup-1' })
      .expect(409);

    expect(res.body).toEqual({ statusCode: 409, message: 'This sku is already taken' });
    await request(app).patch(`/products/${other.id}`).send({ sku: 'DUP-1' }).expect(409);

    // Updates go through the schema's setters too: a lowercase SKU is stored uppercase.
    const renamed = await request(app)
      .patch(`/products/${other.id}`)
      .send({ sku: 'dup-3' })
      .expect(200)
      .json<Product>();

    expect(renamed.sku).toBe('DUP-3');
  });

  test('validates bodies and ids', async () => {
    await request(app).post('/products').send({ name: '', price: -1 }).expect(400);
    await request(app).get('/products/not-an-id').expect(400);
    await request(app).get('/products/000000000000000000000000').expect(404);
    await request(app).patch('/products/000000000000000000000000').send({}).expect(400);
  });

  describe('listing', () => {
    beforeAll(async () => {
      await app.get<Connection>(getConnectionToken()).collection('products').deleteMany({});

      const catalog = [
        { name: 'USB-C Cable (2m)', sku: 'CAB-1', price: 1500, category: 'cables', stock: 50 },
        { name: 'HDMI Cable', sku: 'CAB-2', price: 1200, category: 'cables', stock: 0 },
        {
          name: 'Wireless Earbuds',
          sku: 'AUD-1',
          price: 7900,
          category: 'audio',
          tags: ['wireless'],
          stock: 8,
        },
        { name: 'Bookshelf Speakers', sku: 'AUD-2', price: 19_900, category: 'audio', stock: 2 },
        {
          name: 'Wireless Mouse',
          sku: 'ACC-1',
          price: 2900,
          category: 'accessories',
          tags: ['wireless'],
          stock: 0,
        },
      ];

      for (const product of catalog) await create(product);
    });

    const list = (query: Record<string, string>) =>
      request(app).get('/products').query(query).expect(200).json<Page>();

    test('pages through everything, newest first by default', async () => {
      const first = await list({ limit: '2' });
      const last = await list({ limit: '2', page: '3' });

      expect(first).toMatchObject({ total: 5, page: 1, limit: 2, pages: 3 });
      expect(first.items.map((p) => p.sku)).toEqual(['ACC-1', 'AUD-2']);
      expect(last.items.map((p) => p.sku)).toEqual(['CAB-1']);
    });

    test('filters by category, tag, price range and stock', async () => {
      const skus = async (query: Record<string, string>) =>
        (await list({ sort: 'price', ...query })).items.map((p) => p.sku);

      expect(await skus({ category: 'Cables' })).toEqual(['CAB-2', 'CAB-1']);
      expect(await skus({ tag: 'wireless' })).toEqual(['ACC-1', 'AUD-1']);
      expect(await skus({ minPrice: '2000', maxPrice: '10000' })).toEqual(['ACC-1', 'AUD-1']);
      expect(await skus({ inStock: 'true' })).toEqual(['CAB-1', 'AUD-1', 'AUD-2']);
      expect(await skus({ category: 'audio', inStock: 'true', sort: '-price' })).toEqual([
        'AUD-2',
        'AUD-1',
      ]);
    });

    test('searches names, case-insensitively and literally', async () => {
      expect((await list({ q: 'cable' })).total).toBe(2);
      expect((await list({ q: '(2m)' })).items.map((p) => p.sku)).toEqual(['CAB-1']);
      expect((await list({ q: '.*' })).total).toBe(0);
    });

    test('refuses invalid queries', async () => {
      await request(app).get('/products').query({ limit: '0' }).expect(400);
      await request(app).get('/products').query({ sort: 'stock' }).expect(400);
      await request(app).get('/products').query({ minPrice: '9', maxPrice: '1' }).expect(400);
    });
  });

  test('health and OpenAPI', async () => {
    const ready = await request(app).get('/health/ready').expect(200).json();
    const doc = await request(app).get('/openapi.json').expect(200).json<{ paths: object }>();

    expect(ready).toMatchObject({ status: 'ok', info: { mongodb: { status: 'up' } } });
    expect(Object.keys(doc.paths)).toEqual(['/products', '/products/{id}']);
  });
});
