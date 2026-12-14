import { afterAll, beforeAll, expect, test } from 'bun:test';
import { Test, request, type TestResponse, type TestingModule } from 'bunavel/testing';
import { AppModule, type AppOptions } from '../src/app.module';
import type { Payment, Refund } from '../src/payments/interfaces/payment.interface';

const body = { customer: 'ada', amount: 1500, currency: 'EUR' };

/** A test request is sent when awaited; this sends it now and returns its response later. */
const startNow = (req: PromiseLike<TestResponse>) => Promise.resolve(req);

/** The same e2e tests for the memory store and the Redis store. */
export function paymentsSuite(
  options: () => AppOptions,
  cleanup?: (app: TestingModule) => unknown,
) {
  let app: TestingModule;

  // A fresh key per test, so the Redis runs never meet an earlier run's keys.
  const key = () => crypto.randomUUID();
  const pay = (k: string, b: object = body) =>
    request(app).post('/payments').set('Idempotency-Key', k).send(b);
  const count = async () => (await request(app).get('/payments').json<Payment[]>()).length;

  beforeAll(async () => {
    app = await Test.createTestingModule({ imports: [AppModule.forRoot(options())] }).compile();
    await app.init();
  });

  afterAll(async () => {
    if (app) await cleanup?.(app);

    await app?.close();
  });

  test('a retry with the same key replays the first response and charges once', async () => {
    const k = key();
    const before = await count();
    const first = await pay(k).expect(201).json<Payment>();
    const retry = await pay(k).expect(201).expect('idempotent-replayed', 'true').json<Payment>();

    expect(retry).toEqual(first);
    expect(await count()).toBe(before + 1);
  });

  test('the same key with a different body is a 422', async () => {
    const k = key();

    await pay(k).expect(201);

    const res = await pay(k, { ...body, amount: 9900 })
      .expect(422)
      .expect('content-type', /application\/problem\+json/);

    expect(res.body).toMatchObject({ status: 422 });
  });

  test('a duplicate while the first is still running is a 409', async () => {
    const k = key();
    const first = startNow(pay(k));

    await Bun.sleep(20);
    expect((await pay(k)).status).toBe(409);
    expect((await first).status).toBe(201);
  });

  test('a missing or malformed key is a 400, and nothing is charged', async () => {
    const before = await count();

    await request(app).post('/payments').send(body).expect(400);
    await pay('"unterminated').expect(400);
    expect(await count()).toBe(before);
  });

  test('a duplicate refund waits for the first and gets its response', async () => {
    const payment = await pay(key()).expect(201).json<Payment>();
    const k = key();
    const refund = () =>
      request(app)
        .post(`/payments/${payment.id}/refunds`)
        .set('Idempotency-Key', k)
        .send({ amount: 500 });
    const first = startNow(refund());

    await Bun.sleep(20);

    const b = await refund();
    const a = await first;

    expect([a.status, b.status]).toEqual([201, 201]);
    expect(b.body as Refund).toEqual(a.body as Refund);
    expect(b.headers.get('idempotent-replayed')).toBe('true');
    expect((await request(app).get(`/payments/${payment.id}`).json<Payment>()).refunded).toBe(500);
  });

  test('a client error is stored and replayed too', async () => {
    const payment = await pay(key()).expect(201).json<Payment>();
    const k = key();
    const tooMuch = () =>
      request(app)
        .post(`/payments/${payment.id}/refunds`)
        .set('Idempotency-Key', k)
        .send({ amount: 99_999 });

    await tooMuch().expect(400);
    await tooMuch().expect(400).expect('idempotent-replayed', 'true');
  });
}
