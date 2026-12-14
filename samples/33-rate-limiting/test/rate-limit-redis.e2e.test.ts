import { afterAll, beforeAll, describe, test } from 'bun:test';
import { RedisClient } from 'bun';
import { Bunavel, type Application } from 'bunavel';
import { request } from 'bunavel/testing';
import { AppModule, configureApp } from '../src/app.module';

/* Needs Redis: TEST_REDIS_URL=redis://localhost:6379 bun test */
const REDIS_URL = process.env.TEST_REDIS_URL;

describe.skipIf(!REDIS_URL)('limits shared through Redis (TEST_REDIS_URL)', () => {
  // Two instances of the app, as behind a load balancer.
  const apps: Application[] = [];
  // An issued key, unique per run so counts left in Redis by an earlier run don't matter.
  const key = `shared-${crypto.randomUUID()}`;

  beforeAll(async () => {
    for (let i = 0; i < 2; i++) {
      const app = configureApp(
        await Bunavel.create(AppModule.forRoot({ redisUrl: REDIS_URL, apiKeys: [key] })),
      );

      await app.init();
      apps.push(app);
    }
  });

  afterAll(async () => {
    for (const app of apps) await app.close();

    const redis = new RedisClient(REDIS_URL);
    const keys = (await redis.send('KEYS', ['sample_33_throttler:*'])) as string[];

    if (keys.length > 0) await redis.del(...keys);

    redis.close();
  });

  test('requests to either instance count against one limit', async () => {
    const get = (app: Application) => request(app).get('/cats').set('x-api-key', key);

    await get(apps[0]!).expect(200);
    await get(apps[1]!).expect(200);
    await get(apps[0]!).expect(200);
    // The fourth request in the second is refused, whichever instance it reaches.
    await get(apps[1]!).expect(429);
  });
});
