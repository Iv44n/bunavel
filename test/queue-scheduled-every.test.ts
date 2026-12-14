// @Scheduled({ every }, { immediately }): an `every` schedule always runs its first job at once,
// so `immediately` isn't passed to BullMQ there (it would only warn).
import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { RedisClient } from 'bun';
import { Bunavel, Module } from 'bunavel';
import { QueueModule, QueueRegistry, Scheduled } from 'bunavel/queue';

const REDIS_URL = process.env.TEST_REDIS_URL;

async function until(fn: () => boolean, ms = 5000): Promise<void> {
  const end = Date.now() + ms;

  while (!fn()) {
    if (Date.now() > end) throw new Error('timed out waiting for condition');

    await Bun.sleep(10);
  }
}

describe.skipIf(!REDIS_URL)('@Scheduled every with immediately (TEST_REDIS_URL)', () => {
  const prefix = `bq-test-${crypto.randomUUID().slice(0, 8)}`;

  afterEach(async () => {
    const redis = new RedisClient(REDIS_URL!);
    const keys = (await redis.send('KEYS', [`${prefix}:*`])) as string[];

    if (keys.length > 0) await redis.send('DEL', keys);

    redis.close();
  });

  test('runs at once without BullMQ warning that immediately has no effect', async () => {
    const runs: number[] = [];
    const warn = spyOn(console, 'warn');

    class Heartbeat {
      @Scheduled({ every: 60_000 }, { name: 'heartbeat', immediately: true })
      beat() {
        runs.push(Date.now());
      }
    }

    @Module({
      imports: [QueueModule.forRoot({ connection: REDIS_URL, prefix })],
      providers: [Heartbeat],
    })
    class AppModule {}

    await using app = await Bunavel.create(AppModule);

    try {
      await app.init();
      await until(() => runs.length === 1);

      const scheduler = await app
        .get(QueueRegistry)
        .getQueue('bunavel-scheduled')!
        .getJobScheduler('heartbeat');

      expect(scheduler?.every).toBe(60_000);
      expect(warn.mock.calls.flat().join(' ')).not.toContain('immediately');
    } finally {
      warn.mockRestore();
    }
  });
});
