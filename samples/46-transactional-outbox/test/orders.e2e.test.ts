import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { Test, request, type TestingModule } from 'bunavel/testing';
import { AppModule } from '../src/app.module';
import type { Order } from '../src/orders/interfaces/order.interface';
import type { SentReceipt } from '../src/receipts/interfaces/receipt.interface';
import { createDatabase, dropDatabase, restoreEnv } from './database';

/*
 * Against a real Postgres (TEST_PG_URL). The test creates its own database,
 * sample_46_outbox_<pid>, and drops it at the end. The relay runs in the background as
 * it does in production, so the tests poll for its effects.
 */
const PG_URL = process.env.TEST_PG_URL;
const DB_NAME = `sample_46_outbox_${process.pid}`;
const SAVED_DATABASE_URL = process.env.DATABASE_URL;

if (!PG_URL) console.warn('Skipping the outbox e2e tests: TEST_PG_URL is not set');

type DeadLetter = { id: string; topic: string; reason: string; attempts: number };

async function eventually<T>(read: () => Promise<T>, done: (value: T) => boolean): Promise<T> {
  for (let i = 0; i < 150; i++) {
    const value = await read();

    if (done(value)) return value;

    await Bun.sleep(20);
  }

  throw new Error('timed out');
}

describe.skipIf(!PG_URL)('orders with a transactional outbox (TEST_PG_URL)', () => {
  let app: TestingModule;

  const receipts = () => request(app).get('/receipts').json<SentReceipt[]>();
  const deadLetters = () => request(app).get('/outbox/dead-letters').json<DeadLetter[]>();

  beforeAll(async () => {
    process.env.DATABASE_URL = await createDatabase(PG_URL!, DB_NAME);
    app = await Test.createTestingModule(AppModule).compile();
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
    await dropDatabase(PG_URL!, DB_NAME);
    restoreEnv('DATABASE_URL', SAVED_DATABASE_URL);
  });

  test('a placed order is shipped by the local handler and its receipt is sent', async () => {
    const order = await request(app)
      .post('/orders')
      .send({ email: 'ada@example.com', item: 'book', quantity: 1 })
      .expect(201)
      .json<Order>();

    expect(order).toMatchObject({ email: 'ada@example.com', status: 'placed' });

    const shipped = await eventually(
      () => request(app).get(`/orders/${order.id}`).json<Order>(),
      (o) => o.status === 'shipping',
    );

    expect(shipped.status).toBe('shipping');

    const sent = await eventually(receipts, (r) => r.some((x) => x.orderId === order.id));

    expect(sent.filter((x) => x.orderId === order.id)).toHaveLength(1);
  });

  test('a rolled-back order leaves no messages behind', async () => {
    await request(app)
      .post('/orders')
      .send({ email: 'bob@example.com', item: 'mug', quantity: 99 })
      .expect(409, { statusCode: 409, message: 'Not enough mug in stock' });
    // An order placed after it is published; had bob's messages committed, they would be too.
    const later = await request(app)
      .post('/orders')
      .send({ email: 'bea@example.com', item: 'mug', quantity: 1 })
      .expect(201)
      .json<Order>();

    await eventually(receipts, (r) => r.some((x) => x.orderId === later.id));
    // The relay records a message as published after its publisher returns, so the receipt can
    // be sent while the message is still leased: wait for the backlog to drain.
    const stats = await eventually(
      () => request(app).get('/outbox/stats').json<{ pending: number; dead: number }>(),
      (s) => s.pending === 0,
    );

    expect(stats.dead).toBe(0);
    expect((await receipts()).some((x) => x.email === 'bob@example.com')).toBe(false);
  });

  test('a receipt is retried through a short outage and sent once the gateway is back', async () => {
    await request(app).put('/receipts/gateway').send({ status: 'down' }).expect(200);

    const order = await request(app)
      .post('/orders')
      .send({ email: 'cy@example.com', item: 'book', quantity: 1 })
      .json<Order>();

    await Bun.sleep(150); // the first attempt fails while the gateway is down
    await request(app).put('/receipts/gateway').send({ status: 'up' }).expect(200);
    await eventually(receipts, (r) => r.some((x) => x.orderId === order.id));
  });

  test('an outage longer than the retries dead-letters the receipt; requeue sends it', async () => {
    await request(app).put('/receipts/gateway').send({ status: 'down' }).expect(200);

    const order = await request(app)
      .post('/orders')
      .send({ email: 'dee@example.com', item: 'book', quantity: 1 })
      .json<Order>();

    // 3 attempts, 300ms then 600ms apart.
    const [letter] = await eventually(deadLetters, (d) => d.length === 1);

    expect(letter).toMatchObject({ topic: 'receipt.requested', reason: 'exhausted', attempts: 3 });

    await request(app).put('/receipts/gateway').send({ status: 'up' }).expect(200);
    await request(app)
      .post('/outbox/dead-letters/requeue')
      .send({ ids: [letter!.id] })
      .expect(200, { requeued: 1 });
    await eventually(receipts, (r) => r.some((x) => x.orderId === order.id));
    expect(await deadLetters()).toEqual([]);
  });

  test('an address the provider rejects is dead-lettered at once', async () => {
    await request(app)
      .post('/orders')
      .send({ email: 'nobody@invalid.test', item: 'book', quantity: 1 })
      .expect(201);

    const [letter] = await eventually(deadLetters, (d) => d.length === 1);

    expect(letter).toMatchObject({ reason: 'rejected', attempts: 1 });
  });

  test('rejects an invalid order', async () => {
    await request(app)
      .post('/orders')
      .send({ email: 'not-an-email', item: 'book', quantity: 0 })
      .expect(400);
  });
});
