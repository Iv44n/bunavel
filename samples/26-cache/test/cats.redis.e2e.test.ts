import { describe } from 'bun:test';
import { Redis } from 'bunavel/redis';
import type { TestingModule } from 'bunavel/testing';
import { catsCacheSuite } from './cats.suite';

/*
 * Against a real Redis (TEST_REDIS_URL). Keys are prefixed with sample_26_cache:<run id>:, so two
 * runs at once don't see each other's keys, and deleted at the end.
 */
const REDIS_URL = process.env.TEST_REDIS_URL;
const PREFIX = `sample_26_cache:${crypto.randomUUID()}:`;

async function deleteKeys(app: TestingModule) {
  const redis = app.get(Redis);
  const keys = (await redis.send('KEYS', [`${PREFIX}*`])) as string[];

  if (keys.length > 0) await redis.del(...keys);
}

describe.skipIf(!REDIS_URL)('cats API, Redis cache (TEST_REDIS_URL)', () => {
  catsCacheSuite(() => ({ redisUrl: REDIS_URL, cachePrefix: PREFIX }), deleteKeys);
});
