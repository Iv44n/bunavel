import { RedisClient } from 'bun';
import { testTransport, type TestTransport } from 'bunavel/mail';
import { Test } from 'bunavel/testing';
import { AppModule, type AppOptions } from '../src/app.module';

export const REDIS_URL = process.env.TEST_REDIS_URL;

export const SECRET = 'test-unsubscribe-secret-0123456789abcdef';

/** A Redis key prefix of its own for each run, so runs sharing a Redis never meet. */
export const runPrefix = (name: string) =>
  `emails_and_jobs_${name}_${crypto.randomUUID().slice(0, 8)}`;

/** The app's options for a test: in-memory SQLite, the test outbox, this run's prefix. */
export function testOptions(prefix: string, transport: TestTransport): AppOptions {
  return {
    appUrl: 'http://acme.test',
    redisUrl: REDIS_URL!,
    queuePrefix: prefix,
    databasePath: ':memory:',
    from: 'Acme <hello@acme.test>',
    transport,
    unsubscribeSecret: SECRET,
  };
}

/** The whole app, started: its workers and cron jobs run, its routes answer `request(app)`. */
export async function boot(prefix: string, transport = testTransport()) {
  // The app module is the root, so app.get() reaches what its feature modules export.
  const app = await Test.createTestingModule(
    AppModule.forRoot(testOptions(prefix, transport)),
  ).compile();

  await app.init();

  return app;
}

/** Deletes every key of a prefix. */
export async function deleteKeys(prefix: string) {
  const redis = new RedisClient(REDIS_URL);
  const keys = (await redis.send('KEYS', [`${prefix}:*`])) as string[];

  if (keys.length > 0) await redis.send('DEL', keys);

  redis.close();
}

/** Waits until `check` passes, or fails after `ms`. */
export async function until(check: () => boolean, ms = 5000) {
  const end = Date.now() + ms;

  while (!check()) {
    if (Date.now() > end) throw new Error('timed out');

    await Bun.sleep(10);
  }
}
