import { afterEach, describe, expect, test } from 'bun:test';
import { RedisClient } from 'bun';
import { Bunavel, Module, type Application } from 'bunavel';
import {
  MailModule,
  MailTransportError,
  MailValidationError,
  Mailer,
  template,
  testTransport,
  type MailJobData,
  type MailTransport,
  type MailModuleOptions,
} from 'bunavel/mail';
import { Job, QueueModule, QueueRegistry } from 'bunavel/queue';
import { Welcome } from './fixtures/mail/welcome';

const REDIS_URL = process.env.TEST_REDIS_URL;

if (process.env.TEST_REQUIRE_SERVICES && !REDIS_URL)
  throw new Error('TEST_REDIS_URL is required when TEST_REQUIRE_SERVICES is set');

const FROM = 'Acme <hello@acme.dev>';

async function until(fn: () => boolean | Promise<boolean>, ms = 5000): Promise<void> {
  const end = Date.now() + ms;

  while (!(await fn())) {
    if (Date.now() > end) throw new Error('timed out waiting for condition');

    await Bun.sleep(10);
  }
}

describe.skipIf(!REDIS_URL)('mailer.queue() against a real Redis', () => {
  const apps: Application[] = [];
  const prefixes: string[] = [];

  afterEach(async () => {
    for (const app of apps.splice(0)) await app.close();

    const redis = new RedisClient(REDIS_URL!);

    for (const p of prefixes.splice(0)) {
      const keys = (await redis.send('KEYS', [`${p}:*`])) as string[];

      if (keys.length > 0) await redis.send('DEL', keys);
    }

    redis.close();
  });

  async function boot(mail: MailModuleOptions) {
    const prefix = `mail-test-${crypto.randomUUID().slice(0, 8)}`;

    prefixes.push(prefix);
    @Module({
      imports: [QueueModule.forRoot({ connection: REDIS_URL, prefix }), MailModule.forRoot(mail)],
    })
    class App {}
    const app = await Bunavel.create(App);

    apps.push(app);
    await app.init();
    const queue = app
      .get(QueueRegistry)
      .getQueue(typeof mail.queue === 'object' ? (mail.queue.name ?? 'mail') : 'mail')!;

    return { app, mailer: app.get(Mailer), queue };
  }

  test('templates render at enqueue time; the built-in processor sends the job', async () => {
    const outbox = testTransport();
    const { mailer, queue } = await boot({ from: FROM, transport: outbox, queue: {} });
    const queued = await mailer.queue(
      {
        to: 'ada@example.com',
        subject: 'Welcome',
        react: template(Welcome, { name: 'Ada', url: 'https://x.dev' }),
        attachments: [{ filename: 'hello.txt', content: 'hi there' }],
      },
      { jobOptions: { priority: 1 } },
    );

    expect(queued.jobId).toBeString();

    // The job holds final html/text and base64 attachments, never a React element.
    const job = (await Job.fromId(queue, queued.jobId!))!;
    const data = job.data as MailJobData;

    expect(job.name).toBe('send');
    expect(data.v).toBe(1);
    expect(data.idempotencyKey).toBe(queued.idempotencyKey);
    expect(data.message.react).toBeUndefined();
    expect(data.message.html).toContain('Welcome, <!-- -->Ada');
    expect(data.message.text).toContain('WELCOME, ADA!');
    expect(data.message.attachments[0]).toMatchObject({
      filename: 'hello.txt',
      content: btoa('hi there'),
      encoding: 'base64',
    });
    expect(job.opts.priority).toBe(1);
    expect(job.opts.attempts).toBe(5); // MailModule's default

    await until(() => outbox.sent.length === 1);
    const sent = outbox.last!;

    expect(sent.subject).toBe('Welcome');
    expect(sent.from).toEqual({ name: 'Acme', address: 'hello@acme.dev' });
    expect(sent.idempotencyKey).toBe(queued.idempotencyKey);
    expect(new TextDecoder().decode(sent.attachments[0]!.content)).toBe('hi there');
    await until(async () => (await job.getState()) === 'completed');
    expect((await Job.fromId(queue, queued.jobId!))!.returnvalue).toEqual({
      id: 'test-1',
      transport: 'test',
    });
  });

  test('a retryable failure is retried by BullMQ with the same idempotency key', async () => {
    const outbox = testTransport();

    outbox.failNext(new MailTransportError('test', 'HTTP 503', { status: 503, retryable: true }));
    const { mailer, queue } = await boot({
      from: FROM,
      transport: outbox,
      retries: 0,
      queue: { name: 'mail-retry', defaultJobOptions: { attempts: 2, backoff: 10 } },
    });
    const { jobId, idempotencyKey } = await mailer.queue({
      to: 'a@x.dev',
      subject: 's',
      text: 't',
    });

    await until(() => outbox.sent.length === 1);
    expect(outbox.calls).toBe(2);
    expect(outbox.last!.idempotencyKey).toBe(idempotencyKey);
    const job = (await Job.fromId(queue, jobId!))!;

    await until(async () => (await job.getState()) === 'completed');
    expect((await Job.fromId(queue, jobId!))!.attemptsMade).toBe(2);
  });

  test('a permanent failure (4xx) fails the job without BullMQ retries', async () => {
    const outbox = testTransport();

    outbox.failNext(new MailTransportError('test', 'HTTP 422', { status: 422 }));
    const { mailer, queue } = await boot({ from: FROM, transport: outbox, queue: true });
    const { jobId } = await mailer.queue({ to: 'a@x.dev', subject: 's', text: 't' });
    const job = (await Job.fromId(queue, jobId!))!;

    await until(async () => (await job.getState()) === 'failed');
    const failed = (await Job.fromId(queue, jobId!))!;

    expect(failed.attemptsMade).toBe(1);
    expect(failed.failedReason).toContain('HTTP 422');
    expect(outbox.sent).toHaveLength(0);
  });

  test('an unknown outcome on a transport without idempotency keys fails the job, not retried', async () => {
    const outbox = testTransport({ idempotent: false });

    outbox.failNext(
      new MailTransportError('test', 'timed out', { retryable: true, delivery: 'unknown' }),
    );
    const { mailer, queue } = await boot({
      from: FROM,
      transport: outbox,
      queue: { name: 'mail-unknown', defaultJobOptions: { attempts: 3, backoff: 10 } },
    });
    const { jobId } = await mailer.queue({ to: 'a@x.dev', subject: 's', text: 't' });
    const job = (await Job.fromId(queue, jobId!))!;

    await until(async () => (await job.getState()) === 'failed');
    const failed = (await Job.fromId(queue, jobId!))!;

    expect(failed.attemptsMade).toBe(1);
    expect(failed.failedReason).toContain('Mail delivery unknown, not retried');
    expect(outbox.calls).toBe(1);
  });

  test("an unknown outcome is not retried after the provider's idempotency window", async () => {
    // Idempotent, but keys are forgotten at once: the retry must not send it again.
    const outbox = testTransport({ idempotencyWindow: 1 });

    outbox.failNext(
      new MailTransportError('test', 'timed out', { retryable: true, delivery: 'unknown' }),
    );
    const { mailer, queue } = await boot({
      from: FROM,
      transport: outbox,
      retries: 0,
      queue: { name: 'mail-window', defaultJobOptions: { attempts: 3, backoff: 10 } },
    });
    const { jobId } = await mailer.queue({ to: 'a@x.dev', subject: 's', text: 't' });
    const job = (await Job.fromId(queue, jobId!))!;

    await until(async () => (await job.getState()) === 'failed');
    const failed = (await Job.fromId(queue, jobId!))!;

    expect(failed.attemptsMade).toBe(2);
    expect(failed.failedReason).toContain('idempotency key has expired');
    expect(outbox.calls).toBe(1);
  });

  test('after an unknown outcome on A, later attempts stay on A (no fallback to B)', async () => {
    const a = testTransport({ name: 'a' }); // idempotent, like Resend
    const b = testTransport({ name: 'b', idempotent: false }); // like Postmark

    a.failNext(new MailTransportError('a', 'timed out', { retryable: true, delivery: 'unknown' }));
    a.failNext(new MailTransportError('a', 'HTTP 503', { status: 503, retryable: true }));
    const { mailer, queue } = await boot({
      from: FROM,
      transports: [a, b],
      retries: 0,
      queue: { name: 'mail-pinned', defaultJobOptions: { attempts: 3, backoff: 10 } },
    });
    const { jobId } = await mailer.queue({ to: 'x@x.dev', subject: 's', text: 't' });
    const job = (await Job.fromId(queue, jobId!))!;

    await until(async () => (await job.getState()) === 'completed');
    const done = (await Job.fromId(queue, jobId!))!;

    expect(done.attemptsMade).toBe(3);
    expect(done.returnvalue).toMatchObject({ transport: 'a' });
    expect(b.calls).toBe(0); // the 503 on attempt 2 did not fall back to b
    const data = done.data as MailJobData;

    expect(data.unknownTransport).toBe('a');
    expect(data.unknownAt).toBeNumber();
  });

  test('the idempotency-window margin is proportional: a 1-minute window still retries', async () => {
    const outbox = testTransport({ idempotencyWindow: 60_000 });

    outbox.failNext(
      new MailTransportError('test', 'timed out', { retryable: true, delivery: 'unknown' }),
    );
    const { mailer, queue } = await boot({
      from: FROM,
      transport: outbox,
      retries: 0,
      queue: { name: 'mail-margin', defaultJobOptions: { attempts: 2, backoff: 10 } },
    });
    const { jobId } = await mailer.queue({ to: 'a@x.dev', subject: 's', text: 't' });
    const job = (await Job.fromId(queue, jobId!))!;

    await until(async () => (await job.getState()) === 'completed');
    expect(outbox.sent).toHaveLength(1);
  });

  test('an abort mid-request on a non-idempotent transport fails the job as delivery unknown', async () => {
    let calls = 0;
    const slow: MailTransport = {
      name: 'slow',
      idempotent: false,
      send: (_m, ctx) =>
        new Promise((_, reject) => {
          calls++;
          ctx.signal.addEventListener('abort', () => reject(ctx.signal.reason), { once: true });
        }),
    };
    const { app, mailer, queue } = await boot({
      from: FROM,
      transport: slow,
      timeout: 0,
      queue: { name: 'mail-abort', defaultJobOptions: { attempts: 3, backoff: 10 } },
    });
    const { jobId } = await mailer.queue({ to: 'a@x.dev', subject: 's', text: 't' });

    await until(() => calls === 1);
    app.get(QueueRegistry).getWorker('mail-abort')!.cancelJob(jobId!, 'shutting down');
    const job = (await Job.fromId(queue, jobId!))!;

    await until(async () => (await job.getState()) === 'failed');
    const failed = (await Job.fromId(queue, jobId!))!;

    expect(failed.attemptsMade).toBe(1);
    expect(failed.failedReason).toContain('aborted during a slow request');
    expect((failed.data as MailJobData).unknownTransport).toBe('slow');
    expect(calls).toBe(1);
  });

  test('a failed updateData() does not change the decision: the aborted job still fails for good', async () => {
    const original = Job.prototype.updateData;
    const warn = console.warn;
    const warnings: unknown[][] = [];

    Job.prototype.updateData = () => Promise.reject(new Error('Missing key for job'));
    console.warn = (...args: unknown[]) => void warnings.push(args);

    try {
      let calls = 0;
      const slow: MailTransport = {
        name: 'slow',
        idempotent: false,
        send: (_m, ctx) =>
          new Promise((_, reject) => {
            calls++;
            ctx.signal.addEventListener('abort', () => reject(ctx.signal.reason), { once: true });
          }),
      };
      const { app, mailer, queue } = await boot({
        from: FROM,
        transport: slow,
        timeout: 0,
        queue: { name: 'mail-abort-update', defaultJobOptions: { attempts: 3, backoff: 10 } },
      });
      const { jobId } = await mailer.queue({ to: 'a@x.dev', subject: 's', text: 't' });

      await until(() => calls === 1);
      app.get(QueueRegistry).getWorker('mail-abort-update')!.cancelJob(jobId!, 'stop');
      const job = (await Job.fromId(queue, jobId!))!;

      await until(async () => (await job.getState()) === 'failed');
      const failed = (await Job.fromId(queue, jobId!))!;

      expect(failed.attemptsMade).toBe(1); // UnrecoverableError despite attempts: 3
      expect(failed.failedReason).toContain('aborted during a slow request');
      expect(calls).toBe(1);
      expect(String(warnings[0]?.[0])).toContain('could not record the unknown outcome');
    } finally {
      Job.prototype.updateData = original;
      console.warn = warn;
    }
  });

  test('the first unknown outcome survives job.retry() (kept in job data, not failedReason)', async () => {
    const outbox = testTransport({ idempotencyWindow: 1 });

    outbox.failNext(
      new MailTransportError('test', 'timed out', { retryable: true, delivery: 'unknown' }),
    );
    const { mailer, queue } = await boot({
      from: FROM,
      transport: outbox,
      retries: 0,
      queue: { name: 'mail-retry-manual', defaultJobOptions: { attempts: 1 } },
    });
    const { jobId } = await mailer.queue({ to: 'a@x.dev', subject: 's', text: 't' });
    let job = (await Job.fromId(queue, jobId!))!;

    await until(async () => (await job.getState()) === 'failed');
    job = (await Job.fromId(queue, jobId!))!;
    expect((job.data as MailJobData).unknownAt).toBeNumber();
    await job.retry('failed'); // clears failedReason
    await until(async () => {
      const j = await Job.fromId(queue, jobId!);

      return (await j!.getState()) === 'failed' && !!j!.failedReason?.includes('expired');
    });
    expect(outbox.calls).toBe(1); // not sent again after the window
  });

  test('queue() validates the idempotency key', async () => {
    const { mailer, queue } = await boot({ from: FROM, transport: testTransport(), queue: true });

    await expect(
      mailer.queue({ to: 'a@x.dev', subject: 's', text: 't' }, { idempotencyKey: 'a\nb' }),
    ).rejects.toBeInstanceOf(MailValidationError);
    expect(await queue.count()).toBe(0);
  });

  test('attachments over maxAttachmentBytes are refused at enqueue time', async () => {
    const { mailer, queue } = await boot({
      from: FROM,
      transport: testTransport(),
      queue: { maxAttachmentBytes: 10 },
    });
    const error = await mailer
      .queue({
        to: 'a@x.dev',
        subject: 's',
        text: 't',
        attachments: [{ filename: 'big.bin', content: new Uint8Array(11) }],
      })
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(MailValidationError);
    expect((error as Error).message).toContain('over the 10-byte limit for queued mail');
    expect(await queue.count()).toBe(0);
  });

  test('a malformed job fails at once (validated in the worker)', async () => {
    const outbox = testTransport();
    const { queue } = await boot({ from: FROM, transport: outbox, queue: true });
    const job = await queue.add('send', { v: 1, idempotencyKey: 'k', message: { subject: 'x' } });

    await until(async () => (await job.getState()) === 'failed');
    const failed = (await Job.fromId(queue, job.id!))!;

    expect(failed.failedReason).toContain('to: no recipients');
    expect(outbox.calls).toBe(0);
  });
});
