import { describe } from 'bun:test';
import { Redis } from 'bunavel/redis';
import type { TestingModule } from 'bunavel/testing';
import { paymentsSuite } from './payments.suite';

/*
 * Against a real Redis (TEST_REDIS_URL). Keys are prefixed with sample_48_idempotency:<run id>:,
 * so two runs at once don't meet, and deleted at the end.
 */
const REDIS_URL = process.env.TEST_REDIS_URL;
const PREFIX = `sample_48_idempotency:${crypto.randomUUID()}:`;

if (!REDIS_URL) console.warn('Skipping the Redis store e2e tests: TEST_REDIS_URL is not set');

async function deleteKeys(app: TestingModule) {
  const redis = app.get(Redis);
  const keys = (await redis.send('KEYS', [`${PREFIX}*`])) as string[];

  if (keys.length > 0) await redis.del(...keys);
}

describe.skipIf(!REDIS_URL)('payments API, Redis store (TEST_REDIS_URL)', () => {
  paymentsSuite(() => ({ redisUrl: REDIS_URL, keyPrefix: PREFIX }), deleteKeys);
});
