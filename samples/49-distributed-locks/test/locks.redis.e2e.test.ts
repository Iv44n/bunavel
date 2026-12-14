import { describe } from 'bun:test';
import { RedisClient } from 'bun';
import { locksSuite } from './locks.suite';

/*
 * Against a real Redis (TEST_REDIS_URL). Keys are prefixed with sample_49_locks:<run id>:, so
 * two runs at once don't meet, and deleted at the end.
 */
const REDIS_URL = process.env.TEST_REDIS_URL;
const PREFIX = `sample_49_locks:${crypto.randomUUID()}:`;

if (!REDIS_URL) console.warn('Skipping the Redis lock store e2e tests: TEST_REDIS_URL is not set');

async function deleteKeys() {
  const redis = new RedisClient(REDIS_URL);
  const keys = (await redis.send('KEYS', [`${PREFIX}*`])) as string[];

  if (keys.length > 0) await redis.del(...keys);

  redis.close();
}

describe.skipIf(!REDIS_URL)('two instances, Redis store (TEST_REDIS_URL)', () => {
  locksSuite(
    (instanceId) => ({
      instanceId,
      redisUrl: REDIS_URL,
      keyPrefix: PREFIX,
      exportEveryMs: 0,
    }),
    deleteKeys,
  );
});
