import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { RedisClient } from 'bun';
import { Bunavel, type Application } from 'bunavel';
import { request } from 'bunavel/testing';
import { AppModule } from '../src/app.module';
import { visit } from './session-flow';

/* Needs Redis: TEST_REDIS_URL=redis://localhost:6379 bun test */
const REDIS_URL = process.env.TEST_REDIS_URL;

describe.skipIf(!REDIS_URL)('sessions in Redis (TEST_REDIS_URL)', () => {
  let app: Application;
  let redis: RedisClient;

  const sessionKeys = () => redis.send('KEYS', ['sample_32_sessions:*']) as Promise<string[]>;

  beforeAll(async () => {
    redis = new RedisClient(REDIS_URL);
    app = await Bunavel.create(
      AppModule.forRoot({
        redisUrl: REDIS_URL,
        secrets: ['test-session-secret-0123456789-0123456789'],
      }),
    );
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
    const keys = await sessionKeys();

    if (keys.length > 0) await redis.del(...keys);

    redis.close();
  });

  test('the same visit, with sessions stored in Redis', async () => {
    await visit(app);
  });

  test('sessions are keyed by a hash of the id, under the prefix', async () => {
    const before = (await sessionKeys()).length;
    const res = await request(app).post('/cart/BOOK-1').expect(200);
    const id = res.headers.getSetCookie()[0]!.split(';')[0]!.slice('sid='.length);
    const keys = await sessionKeys();

    expect(keys.length).toBe(before + 1);
    expect(keys.some((key) => key.includes(decodeURIComponent(id).split('.')[0]!))).toBe(false);
  });
});
