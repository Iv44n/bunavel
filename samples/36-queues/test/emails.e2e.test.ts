import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { RedisClient } from 'bun';
import { QueueRegistry, QueueStatus } from 'bunavel/queue';
import { Test, request, type TestingModule } from 'bunavel/testing';
import { AppModule } from '../src/app.module';

/*
 * Against a real Redis (TEST_REDIS_URL). Every key is prefixed with sample_36_queues and deleted
 * at the end; without TEST_REDIS_URL the suite is skipped.
 */
const REDIS_URL = process.env.TEST_REDIS_URL;
const PREFIX = 'sample_36_queues';

type JobStatus = {
  id: string;
  name: string;
  state: string;
  attemptsMade: number;
  result: { messageId: string } | null;
  failedReason: string | null;
};

async function deleteKeys() {
  const redis = new RedisClient(REDIS_URL);
  const keys = (await redis.send('KEYS', [`${PREFIX}:*`])) as string[];

  if (keys.length > 0) await redis.send('DEL', keys);

  redis.close();
}

describe.skipIf(!REDIS_URL)('emails queue against a real Redis (TEST_REDIS_URL)', () => {
  let app: TestingModule;

  /** Polls the job endpoint until the job has completed or failed. */
  async function settled(jobId: string): Promise<JobStatus> {
    for (let i = 0; i < 200; i++) {
      const job = await request(app).get(`/emails/jobs/${jobId}`).expect(200).json<JobStatus>();

      if (job.state === 'completed' || job.state === 'failed') return job;

      await Bun.sleep(25);
    }

    throw new Error(`job ${jobId} did not settle`);
  }

  beforeAll(async () => {
    await deleteKeys();
    // Retries 50 ms apart instead of a second, to keep the test quick.
    app = await Test.createTestingModule({
      imports: [AppModule.forRoot({ redisUrl: REDIS_URL, prefix: PREFIX, backoffMs: 50 })],
    }).compile();
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
    await deleteKeys();
  });

  test('a job is added, processed by the worker, and its result is stored', async () => {
    const { jobId } = await request(app)
      .post('/emails/welcome')
      .send({ to: 'ada@example.com', name: 'Ada' })
      .expect(202)
      .json<{ jobId: string }>();
    const job = await settled(jobId);

    expect(job).toMatchObject({ name: 'welcome', state: 'completed', attemptsMade: 1 });
    expect(job.result?.messageId).toStartWith('msg-');
  });

  test('a transient failure is retried until it succeeds', async () => {
    const { jobId } = await request(app)
      .post('/emails/welcome')
      .send({ to: 'flaky@example.com', name: 'Flo' })
      .expect(202)
      .json<{ jobId: string }>();
    const job = await settled(jobId);

    // Failed twice, delivered on the third and last try.
    expect(job).toMatchObject({ state: 'completed', attemptsMade: 3 });
    const sent = await request(app).get('/emails/sent').expect(200).json<{ to: string }[]>();

    expect(sent).toContainEqual(expect.objectContaining({ to: 'flaky@example.com', attempt: 3 }));
  });

  test('an UnrecoverableError fails the job without retrying', async () => {
    const { jobId } = await request(app)
      .post('/emails/welcome')
      .send({ to: 'nobody@bounce.test', name: 'Nobody' })
      .expect(202)
      .json<{ jobId: string }>();

    expect(await settled(jobId)).toMatchObject({
      state: 'failed',
      attemptsMade: 1,
      failedReason: '550 no such user: nobody@bounce.test',
    });
  });

  test('the schema default is applied, and the order id deduplicates receipts', async () => {
    const body = { to: 'ada@example.com', orderId: 'A-1001', amount: 42 };
    const first = await request(app).post('/emails/receipt').send(body).expect(202).json();

    await request(app).post('/emails/receipt').send(body).expect(202, first);
    expect(first).toEqual({ jobId: 'receipt-A-1001' });
    expect(await settled('receipt-A-1001')).toMatchObject({ name: 'receipt', state: 'completed' });
    const sent = await request(app).get('/emails/sent').expect(200).json<{ subject: string }[]>();

    expect(sent.filter((e) => e.subject === 'Receipt for A-1001: 42.00 USD')).toHaveLength(1);
  });

  test('the worker validates job data: an invalid job fails at once', async () => {
    // The HTTP route validates too, so add the bad job straight to the queue.
    const queue = app.get(QueueRegistry).getQueue('emails')!;
    const bad = await queue.add('welcome', { to: 'not-an-email', name: 'X' });

    expect(await settled(bad.id!)).toMatchObject({ state: 'failed', attemptsMade: 1 });
    expect((await settled(bad.id!)).failedReason).toContain('Invalid data for job "welcome"');
  });

  test('the @Scheduled method ran its first tick when the scheduler was registered', async () => {
    for (let i = 0; i < 100; i++) {
      const snapshots = await request(app).get('/stats').expect(200).json<unknown[]>();

      if (snapshots.length > 0) return;

      await Bun.sleep(25);
    }

    throw new Error('no snapshot taken');
  });

  test('QueueStatus reports counts and recent failures', async () => {
    const [emails] = await app.get(QueueStatus).summary({ queues: ['emails'] });

    expect(emails!.counts.completed).toBeGreaterThanOrEqual(3);
    expect(emails!.failed.map((f) => f.failedReason)).toContain(
      '550 no such user: nobody@bounce.test',
    );
  });
});
