import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { testTransport } from 'bunavel/mail';
import { QueueRegistry } from 'bunavel/queue';
import { SchedulerRegistry } from 'bunavel/schedule';
import type { TestingModule } from 'bunavel/testing';
import { DigestQueue } from '../src/digest/digest.queue';
import { DigestScheduler } from '../src/digest/digest.scheduler';
import { previousDay } from '../src/digest/utils/days.util';
import { UsersRepository } from '../src/users/users.repository';
import { REDIS_URL, boot, deleteKeys, runPrefix, until } from './helpers';

describe.skipIf(!REDIS_URL)('daily digest through the queue (TEST_REDIS_URL)', () => {
  const prefix = runPrefix('digest');
  const outbox = testTransport();
  let app: TestingModule;

  beforeAll(async () => {
    app = await boot(prefix, outbox);

    const users = app.get(UsersRepository);

    users.create({ name: 'Ada', email: 'ada@acme.test' }, new Date('2026-01-14T09:00:00Z'));
    users.create({ name: 'Grace', email: 'grace@acme.test' }, new Date('2026-01-15T10:00:00Z'));
    users.create({ name: 'Lin', email: 'lin@acme.test' }, new Date('2026-01-15T11:00:00Z'));
    users.unsubscribe(3);
  });

  afterAll(async () => {
    await app?.close();
    await deleteKeys(prefix);
  });

  test('planning a day sends one digest to each subscriber', async () => {
    const { jobId } = await app.get(DigestScheduler).plan('2026-01-15');

    expect(jobId).toBe('digest-2026-01-15');
    await until(() => outbox.sent.length === 2);
    // Let any extra job finish before checking there was none.
    await Bun.sleep(200);

    expect(outbox.sent.map((mail) => mail.to[0]?.address).sort()).toEqual([
      'ada@acme.test',
      'grace@acme.test',
    ]);
    expect(outbox.last?.text).toContain('New members: Grace, Lin.');
  });

  test('planning the same day again, from another instance say, sends nothing more', async () => {
    const again = await app.get(DigestScheduler).plan('2026-01-15');

    expect(again).toEqual({
      day: '2026-01-15',
      jobId: 'digest-2026-01-15',
      added: false,
      state: 'completed',
    });
    await Bun.sleep(300);
    expect(outbox.sent).toHaveLength(2);
  });

  test('the cron job runs at 08:00 UTC and plans the day before', async () => {
    const job = app.get(SchedulerRegistry).get('daily-digest');

    expect(job.nextRun()?.toISOString()).toMatch(/T08:00:00\.000Z$/);

    await job.run();
    const queue = app.get(QueueRegistry).getQueue(DigestQueue.name);
    const planned = await queue?.getJob(`digest-${previousDay(new Date())}`);

    expect(planned?.name).toBe('plan');
  });
});
