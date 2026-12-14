import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { testTransport } from 'bunavel/mail';
import { request, type TestingModule } from 'bunavel/testing';
import { PG_URL, bootApp, createDatabase, dropDatabase, restoreEnv } from './support';

describe.skipIf(!PG_URL)('rate limits on sign-in routes (TEST_PG_URL)', () => {
  let app: TestingModule;
  let dbName: string;

  beforeAll(async () => {
    const db = await createDatabase('limits');

    dbName = db.name;
    process.env.AUTH_RATE_LIMIT = '3';
    app = await bootApp(db.url, testTransport());
  });

  afterAll(async () => {
    await app?.close();
    await dropDatabase(dbName);
    restoreEnv();
  });

  test('a client guessing passwords is cut off with a 429 and Retry-After', async () => {
    const guess = () =>
      request(app).post('/auth/login').send({ email: 'ada@example.com', password: 'guess guess' });

    for (let i = 0; i < 3; i++) await guess().expect(401);

    const res = await guess().expect(429);

    expect(Number(res.headers.get('retry-after'))).toBeGreaterThan(0);
  });

  test('ordinary routes keep the looser default limit', async () => {
    for (let i = 0; i < 5; i++) await request(app).get('/orgs').expect(401);
  });
});
