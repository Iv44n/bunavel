import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { Test, request, type TestingModule } from 'bunavel/testing';
import { AppModule } from '../src/app.module';

const ADA = { authorization: 'Bearer test-token-ada-0123456789abcdef' };

// No broker needed: guards and validation run before the handler, so nothing is published.
describe('POST /orders without a broker', () => {
  let app: TestingModule;
  const previous = process.env.API_TOKENS;

  beforeAll(async () => {
    process.env.API_TOKENS = 'test-token-ada-0123456789abcdef:ada';
    app = await Test.createTestingModule(AppModule).compile();
  });

  afterAll(async () => {
    await app.close();

    if (previous === undefined) delete process.env.API_TOKENS;
    else process.env.API_TOKENS = previous;
  });

  test('requires a token', async () => {
    await request(app).get('/orders').expect(401);
    await request(app).get('/orders').set('authorization', 'Bearer dev-token-ada').expect(401);
  });

  test('refuses an invalid order', async () => {
    await request(app)
      .post('/orders')
      .set(ADA)
      .send({ customerEmail: 'not-an-email', items: [] })
      .expect(400);
  });

  test('an unknown order is a 404', async () => {
    await request(app).get(`/orders/${crypto.randomUUID()}`).set(ADA).expect(404);
  });
});

describe('POST /orders rate limit', () => {
  test('ten orders a minute per customer', async () => {
    const previous = process.env.API_TOKENS;

    process.env.API_TOKENS =
      'test-token-ada-0123456789abcdef:ada,test-token-grace-0123456789abcdef:grace';

    const app = await Test.createTestingModule(AppModule).compile();
    // Invalid bodies, so nothing reaches the broker: the limit counts before validation.
    const place = (auth: string) =>
      request(app).post('/orders').set('authorization', `Bearer ${auth}`).send({});

    try {
      for (let i = 0; i < 10; i++) await place('test-token-ada-0123456789abcdef').expect(400);

      const limited = await place('test-token-ada-0123456789abcdef').expect(429);

      expect(limited.headers.get('retry-after')).not.toBeNull();
      await place('test-token-grace-0123456789abcdef').expect(400); // a count of her own
    } finally {
      await app.close();

      if (previous === undefined) delete process.env.API_TOKENS;
      else process.env.API_TOKENS = previous;
    }
  });
});
