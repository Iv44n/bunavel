// LoggerModule with queue jobs (needs TEST_REDIS_URL): every line in a job carries a request
// id, a job gets an access line, and a failed job logs its error.
import { afterEach, describe, expect, test } from 'bun:test';
import { RedisClient } from 'bun';
import { Bunavel, Module, type Application } from 'bunavel';
import { InjectLogger, Logger, LoggerModule } from 'bunavel/logger';
import { captureLogs, testLoggerOptions } from 'bunavel/logger/testing';
import { Processor, QueueModule, queueToken, type Job } from 'bunavel/queue';
import { until } from './fixtures/microservices-helpers';

const REDIS_URL = process.env.TEST_REDIS_URL;

describe.skipIf(!REDIS_URL)('queue jobs', () => {
  const apps: Application[] = [];
  const prefix = `obs-log-${crypto.randomUUID().slice(0, 8)}`;

  afterEach(async () => {
    for (const app of apps.splice(0)) await app.close();

    const redis = new RedisClient(REDIS_URL!);
    const keys = (await redis.send('KEYS', [`${prefix}:*`])) as string[];

    if (keys.length > 0) await redis.send('DEL', keys);

    redis.close();
  });

  test('job lines carry a request id; access lines for done and failed jobs', async () => {
    @Processor('mail')
    class Mailer {
      @InjectLogger() private readonly log!: Logger;
      process(job: Job<{ fail?: boolean }>) {
        this.log.info('sending', { jobId: job.id });

        if (job.data.fail) throw new Error('smtp down');

        return 'sent';
      }
    }
    @Module({
      imports: [
        LoggerModule.forRoot(testLoggerOptions()),
        QueueModule.forRoot({ connection: REDIS_URL, prefix }),
        QueueModule.registerQueue({ name: 'mail' }),
      ],
      providers: [Mailer],
    })
    class M {}
    const app = await Bunavel.create(M);

    apps.push(app);
    const logs = captureLogs(app.get(Logger));

    await app.init();
    const queue = app.get(queueToken('mail'));

    await queue.add('welcome', {});
    await queue.add('broken', { fail: true }, { attempts: 1 });
    await until(() => logs.filter(/^mail\/(welcome|broken) /).length === 2, 10_000);
    const sending = logs.filter('sending');

    expect(sending).toHaveLength(2);
    expect(sending[0]!.fields.requestId).toBeDefined();
    expect(sending[0]!.fields.requestId).not.toBe(sending[1]!.fields.requestId);
    const ok = logs.find('mail/welcome ok')!;

    expect(ok.context).toBe('job');
    expect(ok.fields).toMatchObject({ transport: 'bullmq', outcome: 'ok' });
    const failed = logs.find('mail/broken failed')!;

    expect(failed.level).toBe('error');
    expect(failed.err).toMatchObject({ message: 'smtp down' });
  });
});
