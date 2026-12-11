import { afterEach, describe, expect, test } from 'bun:test';
import { RedisClient } from 'bun';
import {
  Bunavel,
  Injectable,
  InjectionToken,
  Module,
  Scope,
  inject,
  type Application,
} from 'bunavel';
import {
  FlowProducer,
  JOB_REF,
  OnQueueEvent,
  OnWorkerEvent,
  Process,
  Processor,
  Queue,
  QueueEventsListener,
  QueueModule,
  QueueRegistry,
  QueueStatus,
  Scheduled,
  defineQueue,
  flowProducerToken,
  queueToken,
  type Job,
  type JobOf,
  type QueueLogger,
  type QueueSummary,
  type TypedQueue,
} from 'bunavel/queue';
import { z } from 'zod';
import { redisProxy } from './fixtures/redis-proxy';

const REDIS_URL = process.env.TEST_REDIS_URL;

if (process.env.TEST_REQUIRE_SERVICES && !REDIS_URL)
  throw new Error('TEST_REDIS_URL is required when TEST_REQUIRE_SERVICES is set');

const AudioQueue = defineQueue('audio', {
  transcode: z.object({ file: z.string(), bitrate: z.number().default(128) }),
  thumbnail: z.object({ at: z.number().int().nonnegative() }),
});

// ---- compile-time checks (typechecked by `bun run typecheck`, never run) ----

function _typedQueueChecks(queue: TypedQueue<typeof AudioQueue.jobs>) {
  void queue.add('transcode', { file: 'a.wav' }); // bitrate has a default: optional on input
  void queue.add('thumbnail', { at: 3 });
  void queue.addBulk([
    { name: 'transcode', data: { file: 'b.wav', bitrate: 320 } },
    { name: 'thumbnail', data: { at: 1 } },
  ]);
  void queue.upsertJobScheduler(
    'nightly',
    { pattern: '0 3 * * *' },
    { name: 'thumbnail', data: { at: 0 } },
  );
  // @ts-expect-error unknown job name
  void queue.add('transcod', { file: 'a.wav' });
  // @ts-expect-error data of another job
  void queue.add('thumbnail', { file: 'a.wav' });
  // @ts-expect-error wrong field type
  void queue.add('transcode', { file: 1 });
  // @ts-expect-error mismatched name/data pair in addBulk
  void queue.addBulk([{ name: 'thumbnail', data: { file: 'x' } }]);
  // Untyped queues stay plain BullMQ queues.
  const plain: Queue = undefined as unknown as Queue;

  void plain.add('anything', { at: 'all' });
}

function _injectionChecks() {
  const typed: TypedQueue<typeof AudioQueue.jobs> = inject(queueToken(AudioQueue));
  const plain: Queue = inject(queueToken('email'));
  const flow: FlowProducer = inject(flowProducerToken('flows'));
  const job: Job = inject(JOB_REF);
  // A TypedQueue is a Queue: it goes wherever one is expected (bull-board, helpers).
  const asQueue: Queue = inject(queueToken(AudioQueue));
  const queues: Queue[] = [typed, plain];

  return [typed, plain, flow, job, asQueue, queues];
}

class _HandlerChecks {
  transcode(job: JobOf<typeof AudioQueue, 'transcode'>) {
    // Output type: the default made bitrate required.
    const bitrate: number = job.data.bitrate;
    const name: 'transcode' = job.name;

    return [bitrate, name];
  }

  @OnWorkerEvent('failed')
  onFailed(job: Job | undefined, error: Error) {
    return [job, error];
  }

  // @ts-expect-error 'completed' listeners get (job, result, prev), not an Error first
  @OnWorkerEvent('completed')
  onCompleted(_error: Error) {}

  @OnQueueEvent('completed')
  onEvent(args: { jobId: string; returnvalue: unknown }) {
    return args;
  }
}
void [_typedQueueChecks, _injectionChecks, _HandlerChecks];

// ---- without Redis ----

describe('queue declarations', () => {
  test('defineQueue needs Standard Schemas and a valid name', () => {
    expect(() => defineQueue('x', { a: { parse() {} } as never })).toThrow(/Standard Schema/);
    expect(() => defineQueue('a:b', {})).toThrow(/cannot contain ':'/);
    expect(AudioQueue.name).toBe('audio');
    expect(Object.isFrozen(AudioQueue)).toBe(true);
  });

  test('@Scheduled and @Process reject bad arguments when the class is defined', () => {
    expect(() => Scheduled({ every: 0 })).toThrow(/positive integer/);
    expect(() => Scheduled({ every: 1.5 })).toThrow(/positive integer/);
    expect(() => Scheduled('')).toThrow(/cron pattern/);
    expect(() => Process('')).toThrow(/non-empty/);
    expect(() => Processor('a:b')).toThrow(/cannot contain ':'/);
  });

  test('handler decorators refuse static and #private methods', () => {
    expect(() => {
      class _S {
        @Process('x')
        static handle() {}
      }
    }).toThrow("@Process can't be used on static method handle");
    expect(() => {
      class _P {
        @Scheduled({ every: 1000 })
        // oxlint-disable-next-line eslint/no-unused-private-class-members -- the decorator must throw
        #tick() {}
      }
    }).toThrow("@Scheduled can't be used on private method #tick");
    expect(() => {
      class _W {
        @OnWorkerEvent('completed')
        static done() {}
      }
    }).toThrow(/@OnWorkerEvent can't be used on static/);
    expect(() => {
      class _Q {
        @OnQueueEvent('completed')
        // oxlint-disable-next-line eslint/no-unused-private-class-members -- the decorator must throw
        #done() {}
      }
    }).toThrow(/@OnQueueEvent can't be used on private/);
  });

  test('forRoot validates its options', () => {
    expect(() => QueueModule.forRoot({ shutdownTimeout: -1 })).toThrow(/shutdownTimeout/);
    expect(() => QueueModule.forRoot({ healthTimeout: Number.NaN })).toThrow(/healthTimeout/);
    expect(() => QueueModule.forRoot({ scheduler: { concurrency: 0 } })).toThrow(/concurrency/);
    expect(() => QueueModule.forRoot({ client: 'redis' as never })).toThrow(/'bun' or 'ioredis'/);
    expect(() => QueueModule.forRoot({ unknownJobs: { maxWait: -1 } })).toThrow(/maxWait/);
    expect(() => QueueModule.forRoot({ scheduler: { prune: 1 as never } })).toThrow(/prune/);
    expect(() => QueueModule.registerQueue()).toThrow(/no queue/);
  });

  test('queueToken is one token per name, typed or not', () => {
    expect(queueToken(AudioQueue)).toBe(queueToken('audio') as never);
  });
});

// ---- against a real Redis ----

/** Poll until `fn` is true, or fail after `ms`. */
async function until(fn: () => boolean | Promise<boolean>, ms = 5000): Promise<void> {
  const end = Date.now() + ms;

  while (!(await fn())) {
    if (Date.now() > end) throw new Error('timed out waiting for condition');

    await Bun.sleep(10);
  }
}

/** Which driver a BullMQ component was given. */
function driver(connection: unknown): 'bun' | 'ioredis' {
  return (connection as object).constructor.name === 'BunRedisAdapter' ? 'bun' : 'ioredis';
}

function captureLogger() {
  const warnings: string[] = [];
  const errors: Array<{ message: string; error: unknown }> = [];
  const logger: QueueLogger = {
    warn: (m) => warnings.push(m),
    error: (message, error) => errors.push({ message, error }),
  };

  return { logger, warnings, errors };
}

/** A TCP proxy to Redis that can be cut off, to make Redis unreachable for one app. */
async function proxy(target: string): Promise<{ url: string; stop(): void }> {
  const upstream = new URL(target);
  const sockets = new Set<{ end(): void }>();

  type Side = { write(d: Uint8Array): number; end(): void };

  const pipe = (to: () => Side | undefined, pending: Uint8Array[]) => (d: Uint8Array) => {
    const out = to();

    if (out) out.write(d);
    else pending.push(new Uint8Array(d));
  };

  const server = Bun.listen<{ up?: Side; pending: Uint8Array[] }>({
    hostname: '127.0.0.1',
    port: 0,
    socket: {
      async open(client) {
        client.data = { pending: [] };
        sockets.add(client);
        const up = await Bun.connect({
          hostname: upstream.hostname,
          port: Number(upstream.port || 6379),
          socket: {
            data: (_s, d) => void client.write(d),
            close: () => void client.end(),
            error: () => void client.end(),
          },
        });

        sockets.add(up);
        client.data.up = up;

        for (const d of client.data.pending.splice(0)) up.write(d);
      },
      data(client, d) {
        pipe(() => client.data.up, client.data.pending)(d);
      },
      close(client) {
        client.data.up?.end();
      },
      error(client) {
        client.data.up?.end();
      },
    },
  });

  return {
    url: `redis://127.0.0.1:${server.port}`,
    stop() {
      server.stop(true);

      for (const s of sockets) s.end();
    },
  };
}

describe.skipIf(!REDIS_URL)('QueueModule against a real Redis', () => {
  const apps: Application[] = [];
  const prefixes: string[] = [];

  /** A unique key prefix per test, deleted afterwards. */
  function prefix(): string {
    const p = `bq-test-${crypto.randomUUID().slice(0, 8)}`;

    prefixes.push(p);

    return p;
  }

  async function boot(module: Function): Promise<Application> {
    const app = await Bunavel.create(module as never);

    apps.push(app);
    await app.init();

    return app;
  }

  afterEach(async () => {
    for (const app of apps.splice(0)) await app.close();

    const redis = new RedisClient(REDIS_URL!);

    for (const p of prefixes.splice(0)) {
      const keys = (await redis.send('KEYS', [`${p}:*`])) as string[];

      if (keys.length > 0) await redis.send('DEL', keys);
    }

    redis.close();
  });

  test('handlers receive an AbortSignal that worker.cancelJob() aborts', async () => {
    const signals: Array<AbortSignal | undefined> = [];

    @Processor('cancellable')
    class Cancellable {
      process(_job: Job, _token?: string, signal?: AbortSignal) {
        signals.push(signal);

        return new Promise((_, reject) => {
          signal?.addEventListener(
            'abort',
            () => reject(new Error(`aborted: ${String(signal.reason)}`)),
            {
              once: true,
            },
          );
        });
      }
    }

    @Module({
      imports: [
        QueueModule.forRoot({ connection: REDIS_URL, prefix: prefix() }),
        QueueModule.registerQueue({ name: 'cancellable' }),
      ],
      providers: [Cancellable],
    })
    class M {}
    const app = await boot(M);
    const queue = app.get(queueToken('cancellable'));
    const job = await queue.add('work', {});

    await until(() => signals.length === 1);
    expect(signals[0]).toBeInstanceOf(AbortSignal);
    expect(app.get(QueueRegistry).getWorker('cancellable')!.cancelJob(job.id!, 'stop')).toBe(true);
    await until(async () => (await job.getState()) === 'failed');
    expect(signals[0]!.aborted).toBe(true);
    expect((await queue.getJob(job.id!))!.failedReason).toBe('aborted: stop');
  });

  test('typed jobs: @Process dispatch, data validated (defaults applied), invalid data fails without retrying', async () => {
    // unknownJobs.maxWait 0: an undeclared name fails at once too (deferral has its own test).
    const seen: unknown[] = [];

    @Processor(AudioQueue, { concurrency: 2 })
    class AudioConsumer {
      @Process('transcode')
      transcode(job: JobOf<typeof AudioQueue, 'transcode'>) {
        seen.push(job.data);

        return { out: job.data.file.replace('.wav', '.mp3') };
      }

      @Process('thumbnail')
      thumbnail(job: JobOf<typeof AudioQueue, 'thumbnail'>) {
        seen.push(job.data);
      }
    }

    @Module({
      imports: [
        QueueModule.forRoot({
          connection: REDIS_URL,
          prefix: prefix(),
          unknownJobs: { maxWait: 0 },
        }),
        QueueModule.registerQueue(AudioQueue),
      ],
      providers: [AudioConsumer],
    })
    class M {}
    const app = await boot(M);
    const queue = app.get(queueToken(AudioQueue));

    const ok = await queue.add('transcode', { file: 'a.wav' });
    const bad = await queue.add('thumbnail', { at: -1 }, { attempts: 3 });
    // Bypassing the types, as another producer could: an undeclared name.
    const unknown = await (queue as unknown as Queue).add('mystery', {}, { attempts: 3 });

    await until(async () => (await queue.getJobCounts('completed', 'failed')).failed === 2);
    const okJob = await queue.getJob(ok.id!);

    expect(okJob!.returnvalue).toEqual({ out: 'a.mp3' });
    expect(seen).toEqual([{ file: 'a.wav', bitrate: 128 }]);
    // Default drivers: Bun's client for the queue, ioredis for the worker.
    expect(driver(queue.opts.connection)).toBe('bun');
    expect(driver(app.get(QueueRegistry).getWorker('audio')!.opts.connection)).toBe('ioredis');

    const badJob = (await queue.getJob(bad.id!))!;

    expect(await badJob.getState()).toBe('failed');
    expect(badJob.attemptsMade).toBe(1); // UnrecoverableError: no retries despite attempts: 3
    expect(badJob.failedReason).toContain('Invalid data for job "thumbnail"');
    expect(badJob.failedReason).toContain('on queue "audio"');
    expect(badJob.failedReason).toMatch(/at: /);

    const unknownJob = (await queue.getJob(unknown.id!))!;

    expect(unknownJob.attemptsMade).toBe(1);
    expect(unknownJob.failedReason).toContain('"mystery"');
    expect(unknownJob.failedReason).toContain('its jobs: transcode, thumbnail');
  });

  test('process(job) handles names without a @Process method; no handler at all fails clearly', async () => {
    const calls: string[] = [];

    @Processor('mail')
    class MailConsumer {
      @Process('welcome')
      welcome(job: Job) {
        calls.push(`welcome:${job.data.to}`);
      }
      process(job: Job) {
        calls.push(`process:${job.name}`);

        return 'fallback';
      }
    }

    @Processor('strict')
    class StrictConsumer {
      @Process('only')
      only() {
        calls.push('only');
      }
    }

    @Module({
      imports: [
        QueueModule.forRoot({
          connection: REDIS_URL,
          prefix: prefix(),
          unknownJobs: { maxWait: 0 },
        }),
        QueueModule.registerQueue({ name: 'mail' }, { name: 'strict' }),
      ],
      providers: [MailConsumer, StrictConsumer],
    })
    class M {}
    const app = await boot(M);
    const mail = app.get(queueToken('mail'));
    const strict = app.get(queueToken('strict'));

    await mail.add('welcome', { to: 'ada' });
    await mail.add('digest', {});
    await strict.add('only', {});
    const other = await strict.add('other', {}, { attempts: 2 });

    await until(async () => (await strict.getJobCounts('failed')).failed === 1);
    await until(async () => (await mail.getJobCounts('completed')).completed === 2);
    expect(calls.sort()).toEqual(['only', 'process:digest', 'welcome:ada']);
    const failed = (await strict.getJob(other.id!))!;

    expect(failed.attemptsMade).toBe(1);
    expect(failed.failedReason).toBe(
      'No handler for job "other" (id 2) on queue "strict": StrictConsumer handles only and has no process(job) method',
    );
  });

  test('@OnWorkerEvent and @QueueEventsListener + @OnQueueEvent', async () => {
    const workerEvents: string[] = [];
    const queueEvents: string[] = [];

    @Processor('events')
    class Consumer {
      process(job: Job) {
        if (job.data.fail) throw new Error('boom');

        return job.data.n * 2;
      }
      @OnWorkerEvent('completed')
      done(job: Job, result: unknown) {
        workerEvents.push(`completed:${job.id}:${String(result)}`);
      }
      @OnWorkerEvent('failed')
      failed(job: Job | undefined, error: Error) {
        workerEvents.push(`failed:${job?.id}:${error.message}`);
      }
    }

    @QueueEventsListener('events')
    class Listener {
      @OnQueueEvent('completed')
      completed({ jobId, returnvalue }: { jobId: string; returnvalue: unknown }) {
        queueEvents.push(`completed:${jobId}:${String(returnvalue)}`);
      }
      @OnQueueEvent('failed')
      failed({ jobId, failedReason }: { jobId: string; failedReason: string }) {
        queueEvents.push(`failed:${jobId}:${failedReason}`);
      }
    }

    @Module({
      imports: [
        QueueModule.forRoot({ connection: REDIS_URL, prefix: prefix() }),
        QueueModule.registerQueue({ name: 'events' }),
      ],
      providers: [Consumer, Listener],
    })
    class M {}
    const app = await boot(M);

    // Let the listener's first XREAD reach Redis (it reads from '$': only new events).
    await Bun.sleep(100);
    const queue = app.get(queueToken('events'));

    await queue.add('x', { n: 21 });
    await queue.add('y', { fail: true });
    await until(() => workerEvents.length === 2 && queueEvents.length === 2);
    expect(workerEvents.sort()).toEqual(['completed:1:42', 'failed:2:boom']);
    expect(queueEvents.sort()).toEqual(['completed:1:42', 'failed:2:boom']);
  });

  test('request-scoped processors: one scope per job, JOB_REF is the job, scope ends when the job settles', async () => {
    const log: string[] = [];
    let instances = 0;

    @Injectable({ scope: Scope.REQUEST })
    class JobContext {
      readonly job = inject(JOB_REF);
      onRequestDestroy() {
        log.push(`destroy:${this.job.id}`);
      }
    }

    @Processor('scoped', { concurrency: 2 })
    class ScopedConsumer {
      private readonly ctx = inject(JobContext); // bubbles: ScopedConsumer is request-scoped
      readonly n = ++instances;
      async process(job: Job) {
        expect(this.ctx.job).toBe(job);
        log.push(`run:${job.id}`);
        await Bun.sleep(20);

        if (job.data.fail) throw new Error('nope');
      }
    }

    @Injectable({ scope: Scope.TRANSIENT })
    @Processor('transient')
    class TransientConsumer {
      readonly job = inject(JOB_REF);
      process(job: Job) {
        log.push(`transient:${job.id}:${this.job === job}`);
      }
    }

    @Module({
      imports: [
        QueueModule.forRoot({ connection: REDIS_URL, prefix: prefix() }),
        QueueModule.registerQueue({ name: 'scoped' }, { name: 'transient' }),
      ],
      providers: [JobContext, ScopedConsumer, TransientConsumer],
    })
    class M {}
    const app = await boot(M);

    expect(instances).toBe(0); // nothing built at boot
    const scoped = app.get(queueToken('scoped'));

    await scoped.add('a', {});
    await scoped.add('b', { fail: true });
    await scoped.add('c', {});
    await app.get(queueToken('transient')).add('t', {});
    await until(() => log.filter((l) => l.startsWith('destroy')).length === 3);
    await until(() => log.some((l) => l.startsWith('transient')));
    expect(instances).toBe(3);

    for (const id of ['1', '2', '3']) {
      expect(log.indexOf(`run:${id}`)).toBeLessThan(log.indexOf(`destroy:${id}`));
    }

    expect(log).toContain('transient:1:true');
  });

  test('boot fails clearly: unregistered queue, two processors, undeclared @Process name, scoped listeners', async () => {
    const cases: Array<[string, Function[], unknown[], RegExp]> = [];

    @Processor('nowhere')
    class Orphan {
      process() {}
    }
    cases.push(['orphan', [Orphan], [], /no queue named "nowhere" is registered/]);

    @Processor('dup')
    class A {
      process() {}
    }
    @Processor('dup')
    class B {
      process() {}
    }
    cases.push(['dup', [A, B], [{ name: 'dup' }], /One @Processor per queue/]);

    @Processor(AudioQueue)
    class Typo {
      @Process('transcoed')
      t() {}
    }
    cases.push([
      'typo',
      [Typo],
      [AudioQueue],
      /@Process\('transcoed'\) is not a job of queue "audio"/,
    ]);

    @Processor('empty')
    class Empty {}
    cases.push(['empty', [Empty], [{ name: 'empty' }], /add a process\(job\) method/]);

    @Injectable({ scope: Scope.REQUEST })
    @QueueEventsListener('audio')
    class ScopedListener {}
    cases.push(['listener', [ScopedListener], [], /Queue event listeners need a singleton/]);

    @Injectable({ scope: Scope.REQUEST })
    @Processor('ev')
    class ScopedWithEvents {
      process() {}
      @OnWorkerEvent('completed')
      done() {}
    }
    cases.push(['events', [ScopedWithEvents], [{ name: 'ev' }], /no long-lived instance/]);

    for (const [, providers, queues, error] of cases) {
      @Module({
        imports: [
          QueueModule.forRoot({ connection: REDIS_URL, prefix: prefix() }),
          ...(queues.length > 0 ? [QueueModule.registerQueue(...(queues as never[]))] : []),
        ],
        providers: providers as never[],
      })
      class M {}
      const app = await Bunavel.create(M);

      apps.push(app);
      await expect(app.init()).rejects.toThrow(error);
    }
  });

  test('a bad connection fails boot within healthTimeout', async () => {
    @Module({
      imports: [
        QueueModule.forRoot({ connection: 'redis://127.0.0.1:1', healthTimeout: 300 }),
        QueueModule.registerQueue({ name: 'never' }),
      ],
    })
    class M {}
    const start = performance.now();

    await expect(Bunavel.create(M)).rejects.toThrow(/could not connect queue "never"/);
    expect(performance.now() - start).toBeLessThan(2000);
  });

  test('@Scheduled runs once per tick across instances; stale schedulers stay until pruneSchedulers()', async () => {
    const p = prefix();
    const runs: string[] = [];

    class Jobs {
      @Scheduled({ every: 300 }, { data: { kind: 'every' } })
      tick(job: Job) {
        runs.push(job.data.kind);
      }
      @Scheduled('* * * * * *', { name: 'cron-second', tz: 'UTC' })
      cron() {
        runs.push('cron');
      }
    }

    // A scheduler left behind by a method that no longer exists.
    const stale = new Queue('bunavel-scheduled', { connection: { url: REDIS_URL }, prefix: p });

    await stale.upsertJobScheduler('Gone.method', { every: 60_000 }, { name: 'Gone.method' });
    await stale.close();

    const { logger, warnings } = captureLogger();

    @Module({
      imports: [QueueModule.forRoot({ connection: REDIS_URL, prefix: p, logger })],
      providers: [Jobs],
    })
    class Instance {}
    // Two "instances" of the same app: same Redis, same prefix.
    const one = await boot(Instance);

    await boot(Instance);
    const removals = () => warnings.filter((w) => w.startsWith('removed'));

    // Boot never removes schedulers: another app version may still declare it.
    expect(removals()).toEqual([]);
    const queue = one.get(QueueRegistry).getQueue('bunavel-scheduled')!;
    const keys = async () => (await queue.getJobSchedulers()).map((s) => s.key).sort();

    expect(await keys()).toEqual(['Gone.method', 'Jobs.tick', 'cron-second']);
    expect(await one.get(QueueRegistry).pruneSchedulers()).toEqual(['Gone.method']);
    expect(removals()).toEqual([
      'removed job scheduler "Gone.method" from "bunavel-scheduled": no @Scheduled method declares it',
    ]);
    expect(await keys()).toEqual(['Jobs.tick', 'cron-second']);

    await Bun.sleep(2100);
    const every = runs.filter((r) => r === 'every').length;
    const cron = runs.filter((r) => r === 'cron').length;

    // Per instance it would be ~14 and ~4: each tick ran on exactly one of them.
    expect(every).toBeGreaterThanOrEqual(5);
    expect(every).toBeLessThanOrEqual(9);
    expect(cron).toBeGreaterThanOrEqual(1);
    expect(cron).toBeLessThanOrEqual(3);
  });

  test('request-scoped @Scheduled methods get a new instance per run', async () => {
    const ids: unknown[] = [];

    @Injectable({ scope: Scope.REQUEST })
    class PerRun {
      readonly job = inject(JOB_REF);
      @Scheduled({ every: 100 })
      run() {
        ids.push(this.job.id);
      }
    }

    @Module({
      imports: [QueueModule.forRoot({ connection: REDIS_URL, prefix: prefix() })],
      providers: [PerRun],
    })
    class M {}
    await boot(M);
    await until(() => ids.length >= 2);
    expect(new Set(ids).size).toBe(ids.length);
  });

  test('flow producers: parent runs after its children, with their results', async () => {
    let total: unknown;

    @Processor('steps')
    class Steps {
      process(job: Job) {
        return job.data.n * 2;
      }
    }

    @Processor('parent')
    class Parent {
      async process(job: Job) {
        const values = await job.getChildrenValues<number>();

        total = Object.values(values).reduce((a, b) => a + b, 0);

        return total;
      }
    }

    class Producer {
      readonly flows = inject(flowProducerToken('flows'));
    }

    const p = prefix();

    @Module({
      imports: [
        QueueModule.forRoot({ connection: REDIS_URL, prefix: p }),
        QueueModule.registerQueue({ name: 'steps' }, { name: 'parent' }),
        QueueModule.registerFlowProducer({ name: 'flows' }),
      ],
      providers: [Steps, Parent, Producer],
    })
    class M {}
    const app = await boot(M);

    await app.get(Producer).flows.add({
      name: 'sum',
      queueName: 'parent',
      prefix: p,
      children: [1, 2, 3].map((n) => ({
        name: 'double',
        queueName: 'steps',
        prefix: p,
        data: { n },
      })),
    });
    await until(() => total !== undefined);
    expect(total).toBe(12);
  });

  test('manualRegistration: nothing processes until QueueRegistry.register()', async () => {
    let done = 0;

    @Processor('manual')
    class Consumer {
      process() {
        done++;
      }
    }

    @Module({
      imports: [
        QueueModule.forRoot({ connection: REDIS_URL, prefix: prefix(), manualRegistration: true }),
        QueueModule.registerQueue({ name: 'manual' }),
      ],
      providers: [Consumer],
    })
    class M {}
    const app = await boot(M);

    await app.get(queueToken('manual')).add('x', {});
    await Bun.sleep(200);
    const registry = app.get(QueueRegistry);

    expect(done).toBe(0);
    expect(registry.registered).toBe(false);
    expect(registry.getWorker('manual')).toBeUndefined();
    await registry.register();
    await registry.register(); // idempotent
    await until(() => done === 1);
    expect(registry.getWorker('manual')!.isRunning()).toBe(true);
  });

  test('shutdown waits for active jobs; shutdownTimeout bounds the wait', async () => {
    const log: string[] = [];

    @Processor('slow', { concurrency: 2 })
    class Slow {
      async process(job: Job) {
        log.push(`start:${job.id}`);
        await Bun.sleep(job.data.ms);
        log.push(`end:${job.id}`);
      }
    }

    function moduleWith(p: string, shutdownTimeout?: number) {
      @Module({
        imports: [
          QueueModule.forRoot({ connection: REDIS_URL, prefix: p, shutdownTimeout, logger }),
          QueueModule.registerQueue({ name: 'slow' }),
        ],
        providers: [Slow],
      })
      class M {}

      return M;
    }

    const { logger, warnings } = captureLogger();

    const graceful = await boot(moduleWith(prefix()));

    await graceful.get(queueToken('slow')).add('x', { ms: 300 });
    await until(() => log.includes('start:1'));
    await graceful.close();
    expect(log).toEqual(['start:1', 'end:1']);
    expect(warnings).toEqual([]);

    log.length = 0;
    const p = prefix();
    const bounded = await boot(moduleWith(p, 100));
    const queue = bounded.get(queueToken('slow'));
    const job = await queue.add('x', { ms: 1500 });

    await until(() => log.includes(`start:${job.id}`));
    const start = performance.now();

    await bounded.close();
    expect(performance.now() - start).toBeLessThan(1000);
    expect(log).toEqual([`start:${job.id}`]);
    expect(warnings).toEqual([
      'worker for "slow" still had 1 active job(s) after 100ms; closing anyway. ' +
        'They stay active until another worker finds them stalled and retries them',
    ]);
    // The cut-off job is still active in Redis: another worker will find it stalled and retry it.
    const check = new Queue('slow', { connection: { url: REDIS_URL }, prefix: p });

    expect(await check.getJobState(job.id!)).toBe('active');
    await check.close();
    await until(() => log.includes(`end:${job.id}`), 3000); // let the orphaned run finish
  });

  test('QueueStatus: JSON counts per state and recent failures, mountable with app.mount()', async () => {
    @Processor('status')
    class Consumer {
      process(job: Job) {
        if (job.data.fail) throw new Error(`failure ${job.data.fail}`);
      }
    }

    @Module({
      imports: [
        QueueModule.forRoot({ connection: REDIS_URL, prefix: prefix() }),
        QueueModule.registerQueue({ name: 'status' }, { name: 'idle' }),
      ],
      providers: [Consumer],
    })
    class M {}
    const app = await Bunavel.create(M);

    apps.push(app);
    app.mount('/admin/queues', app.get(QueueStatus).fetch);
    await app.init();
    const queue = app.get(queueToken('status'));

    await queue.add('ok', {});
    await queue.add('bad', { fail: 1 });
    await queue.add('bad', { fail: 2 });
    await queue.add('later', {}, { delay: 60_000 });
    await until(async () => (await queue.getJobCounts('failed')).failed === 2);
    await until(async () => (await queue.getJobCounts('completed')).completed === 1);

    const res = await app.handle(new Request('http://x/admin/queues'));

    expect(res.status).toBe(200);
    const { queues } = (await res.json()) as { queues: QueueSummary[] };

    expect(queues.map((q) => q.name).sort()).toEqual(['idle', 'status']);
    const status = queues.find((q) => q.name === 'status')!;

    expect(status.counts).toEqual({
      waiting: 0,
      active: 0,
      delayed: 1,
      prioritized: 0,
      'waiting-children': 0,
      completed: 1,
      failed: 2,
    });
    expect(status.paused).toBe(false);
    expect(status.failed.map((f) => f.failedReason)).toEqual(['failure 2', 'failure 1']);
    expect(status.failed[0]).not.toHaveProperty('data');

    const one = await app.handle(new Request('http://x/admin/queues?queue=status&failed=1'));
    const body = (await one.json()) as { queues: QueueSummary[] };

    expect(body.queues).toHaveLength(1);
    expect(body.queues[0]!.failed).toHaveLength(1);
    expect((await app.handle(new Request('http://x/admin/queues?queue=nope'))).status).toBe(404);
    expect((await app.handle(new Request('http://x/admin/queues?failed=500'))).status).toBe(400);
    expect(
      (await app.handle(new Request('http://x/admin/queues', { method: 'POST' }))).status,
    ).toBe(405);
  });

  test('forRootAsync with a named config, and ioredis for every component', async () => {
    const results: string[] = [];

    class Settings {
      readonly url = REDIS_URL!;
    }
    @Module({ providers: [Settings], exports: [Settings] })
    class SettingsModule {}

    @Processor('alt-queue')
    class Consumer {
      process(job: Job) {
        results.push(job.data.v);
      }
    }

    const p = prefix();

    @Module({
      imports: [
        QueueModule.forRoot({ connection: REDIS_URL, prefix: prefix() }),
        QueueModule.forRootAsync({
          configKey: 'alt',
          imports: [SettingsModule],
          inject: [Settings],
          useFactory: async (s: Settings) => ({ connection: s.url, prefix: p, client: 'ioredis' }),
        }),
        QueueModule.registerQueue({ name: 'alt-queue', configKey: 'alt' }),
      ],
      providers: [Consumer],
    })
    class M {}
    const app = await boot(M);
    const queue = app.get(queueToken('alt-queue'));

    expect(queue.opts.prefix).toBe(p);
    await queue.add('x', { v: 'via ioredis' });
    await until(() => results.length === 1);
    expect(results).toEqual(['via ioredis']);
    const worker = app.get(QueueRegistry).getWorker('alt-queue')!;

    expect(driver(worker.opts.connection)).toBe('ioredis');
    expect(driver(queue.opts.connection)).toBe('ioredis');
  });

  test("client: 'bun' runs every component on Bun's client", async () => {
    const events: string[] = [];

    @Processor('on-bun')
    class Consumer {
      process(job: Job) {
        return job.data.v;
      }
    }

    @QueueEventsListener('on-bun')
    class Listener {
      @OnQueueEvent('completed')
      completed({ returnvalue }: { returnvalue: unknown }) {
        events.push(String(returnvalue));
      }
    }

    @Module({
      imports: [
        QueueModule.forRoot({ connection: REDIS_URL, prefix: prefix(), client: 'bun' }),
        QueueModule.registerQueue({ name: 'on-bun' }),
      ],
      providers: [Consumer, Listener],
    })
    class M {}
    const app = await boot(M);

    await Bun.sleep(100);
    const queue = app.get(queueToken('on-bun'));

    await queue.add('x', { v: 'bun' });
    await until(() => events.length === 1);
    expect(events).toEqual(['bun']);
    expect(driver(app.get(QueueRegistry).getWorker('on-bun')!.opts.connection)).toBe('bun');
    expect(driver(queue.opts.connection)).toBe('bun');
  });

  test('the same queue registered from two modules is one Queue', async () => {
    class A {
      readonly q = inject(queueToken('shared'));
    }
    @Module({
      imports: [QueueModule.registerQueue({ name: 'shared' })],
      providers: [A],
      exports: [A],
    })
    class ModA {}
    class B {
      readonly q = inject(queueToken('shared'));
    }
    @Module({
      imports: [QueueModule.registerQueue({ name: 'shared' })],
      providers: [B],
      exports: [B],
    })
    class ModB {}
    @Module({
      imports: [QueueModule.forRoot({ connection: REDIS_URL, prefix: prefix() }), ModA, ModB],
    })
    class M {}
    const app = await boot(M);

    expect(app.get(A).q).toBe(app.get(B).q);
  });

  test('discovery skips a useValue provider without a constructor', async () => {
    const runs: string[] = [];

    @Processor('plain')
    class Consumer {
      process(job: Job) {
        runs.push(job.name);
      }
    }
    @Module({
      imports: [
        QueueModule.forRoot({ connection: REDIS_URL, prefix: prefix() }),
        QueueModule.registerQueue({ name: 'plain' }),
      ],
      providers: [
        Consumer,
        { provide: new InjectionToken<object>('V'), useValue: Object.create(null) },
      ],
    })
    class M {}
    const app = await boot(M);

    await app.get(queueToken('plain')).add('x', {});
    await until(() => runs.length === 1);
  });

  test('unknown job names are put back for another worker; exhausted put-backs and invalid data fail', async () => {
    const p = prefix();
    const runs: string[] = [];
    const Shared = defineQueue('shared', { a: z.object({}), b: z.object({ n: z.number() }) });

    // The old version only knows job "a"; it is the only worker when "b" arrives.
    @Processor('shared')
    class OldConsumer {
      @Process('a')
      a() {
        runs.push('old:a');
      }
    }
    // An idle worker checks for due delayed jobs every drainDelay (default 5 s), while the
    // worker that put a job back is woken when it is due, so it often wins it again. A short
    // drainDelay keeps the hand-over within the test's wait.
    @Processor(Shared, { drainDelay: 0.2 })
    class NewConsumer {
      @Process('a')
      a() {
        runs.push('new:a');
      }
      @Process('b')
      b(job: JobOf<typeof Shared, 'b'>) {
        runs.push(`new:b:${job.data.n}`);
      }
    }
    const { logger, warnings } = captureLogger();
    const config = QueueModule.forRoot({
      connection: REDIS_URL,
      prefix: p,
      logger,
      // Both versions compete for the put-back job, so the old one may win it a few times.
      unknownJobs: { maxWait: 60_000, delay: 20 },
    });

    @Module({
      imports: [config, QueueModule.registerQueue({ name: 'shared' })],
      providers: [OldConsumer],
    })
    class Old {}
    @Module({ imports: [config, QueueModule.registerQueue(Shared)], providers: [NewConsumer] })
    class New {}

    const old = await boot(Old);
    const queue = old.get(queueToken('shared'));
    const job = await queue.add('b', { n: 1 });

    await until(() =>
      warnings.some((w) => w.includes('No handler for job "b"') && w.includes('putting it back')),
    );
    // The warning comes just before the move, and the old worker takes the job again when it is due.
    await until(async () => (await queue.getJobState(job.id!)) === 'delayed');
    const fresh = await boot(New);

    // Both versions are up, as in a deploy; then the old one stops, so the hand-over does not
    // depend on which worker wins the put-back job (each loss doubles the next delay).
    await old.close();
    const queue2 = fresh.get(queueToken('shared'));

    await until(async () => (await queue2.getJobState(job.id!)) === 'completed', 15_000);
    expect(runs).toContain('new:b:1');
    const done = (await queue2.getJob(job.id!))!;

    // Put-backs restart the job without counting attempts: only the run that completed counts.
    expect(done.attemptsMade).toBe(1);
    expect(done.attemptsStarted).toBeGreaterThanOrEqual(2);

    // Invalid data for a known name still fails at once (on the new worker).
    const bad = await queue2.add('b', { n: 'x' } as never, { attempts: 3 });

    await until(async () => (await queue2.getJobState(bad.id!)) === 'failed');
    expect((await queue2.getJob(bad.id!))!.attemptsMade).toBe(1);

    // No worker knows "lonely": failed after `retries` put-backs.
    @Processor('orphans')
    class Orphans {
      @Process('known')
      known() {}
    }
    @Module({
      imports: [
        QueueModule.forRoot({
          connection: REDIS_URL,
          prefix: prefix(),
          logger,
          unknownJobs: { maxWait: 400, delay: 50 },
        }),
        QueueModule.registerQueue({ name: 'orphans' }),
      ],
      providers: [Orphans],
    })
    class Lonely {}
    const lonely = await boot(Lonely);
    const orphans = lonely.get(queueToken('orphans'));
    const orphan = await orphans.add('lonely', {}, { attempts: 3 });
    const added = Date.now();

    await until(async () => (await orphans.getJobState(orphan.id!)) === 'failed');
    expect(Date.now() - added).toBeGreaterThanOrEqual(400);
    const failed = (await orphans.getJob(orphan.id!))!;

    expect(failed.failedReason).toContain('No handler for job "lonely"');
    expect(failed.failedReason).toMatch(/\(put back for \d+ms; no worker ran it\)$/);
    expect(failed.attemptsMade).toBe(1); // put-backs used none of the 3 attempts
    // A manual retry opens a new window instead of failing at once.
    await failed.retry();
    const retried = Date.now();

    await until(async () => (await orphans.getJobState(orphan.id!)) === 'failed');
    expect(Date.now() - retried).toBeGreaterThanOrEqual(400);
  }, 30_000);

  test('a put-back job that reaches a handler closes its window; a later put-back starts a new one', async () => {
    const p = prefix();
    let failFirst = true;

    @Processor('window')
    class OldWorker {
      @Process('a')
      a() {}
    }
    @Processor('window')
    class NewWorker {
      @Process('b')
      b() {
        if (failFirst) {
          failFirst = false;
          throw new Error('retry me');
        }
      }
    }
    const { logger, warnings } = captureLogger();
    const config = QueueModule.forRoot({
      connection: REDIS_URL,
      prefix: p,
      logger,
      unknownJobs: { maxWait: 800, delay: 50 },
    });
    const queueModule = QueueModule.registerQueue({ name: 'window' });

    @Module({ imports: [config, queueModule], providers: [OldWorker] })
    class Old {}
    @Module({ imports: [config, queueModule], providers: [NewWorker] })
    class New {}

    let app = await boot(Old);
    const queue = new Queue('window', { connection: { url: REDIS_URL }, prefix: p });
    const job = await queue.add('b', {}, { attempts: 2, backoff: { type: 'fixed', delay: 1500 } });

    await until(() => warnings.some((w) => w.includes('putting it back')));
    await app.close();

    // A capable worker takes it; the handler fails once, so it is retried in 1.5 s.
    app = await boot(New);
    await until(async () => (await queue.getJob(job.id!))!.attemptsMade === 1);
    await app.close();
    expect(await queue.getJobState(job.id!)).toBe('delayed');

    // The retry lands on an old worker after maxWait has passed since the first put-back.
    await Bun.sleep(1000);
    warnings.length = 0;
    app = await boot(Old);
    await until(() => warnings.some((w) => w.includes('putting it back')));
    await Bun.sleep(100);
    // A new window: put back (delayed, or already taken again), not failed.
    expect(await queue.getJobState(job.id!)).not.toBe('failed');
    const { logs } = await queue.getJobLogs(job.id!);

    expect(logs.filter((l) => l === 'bunavel: put-back window closed')).toHaveLength(1);
    await queue.close();
  }, 20_000);

  test('without job logs, put-backs are bounded by a count that fits maxWait', async () => {
    @Processor('nologs')
    class Known {
      @Process('known')
      known() {}
    }
    @Module({
      imports: [
        QueueModule.forRoot({
          connection: REDIS_URL,
          prefix: prefix(),
          logger: captureLogger().logger,
          unknownJobs: { maxWait: 400, delay: 50 },
        }),
        QueueModule.registerQueue({ name: 'nologs' }),
      ],
      providers: [Known],
    })
    class M {}
    const app = await boot(M);
    const queue = app.get(queueToken('nologs'));

    // As on a backend that keeps no job logs: a marker written is never read back.
    queue.getJobLogs = async () => ({ logs: [], count: 0 });
    const job = await queue.add('unknown', {}, { attempts: 3 });

    await until(async () => (await queue.getJobState(job.id!)) === 'failed', 5000);
    const failed = (await queue.getJob(job.id!))!;

    // Waits of 50, 50, 100 and 200 ms fill maxWait (400 ms): 4 put-backs, then it fails.
    expect(failed.failedReason).toContain('(put back 4 times; no worker ran it)');
    expect(failed.attemptsStarted).toBe(5);
    expect(failed.attemptsMade).toBe(1);
  });

  test('an empty log opens a window: delayed jobs and jobs that stalled before are put back first', async () => {
    const p = prefix();
    const queue = new Queue('fresh', { connection: { url: REDIS_URL }, prefix: p });
    // Created long before it is first seen: due after more than maxWait.
    const delayed = await queue.add('unknown', {}, { delay: 2500 });
    // Started once already (a stall) without any put-back.
    const stalled = await queue.add('unknown', {});
    const redis = new RedisClient(REDIS_URL!);

    await redis.send('HINCRBY', [`${p}:fresh:${stalled.id}`, 'ats', '1']);
    redis.close();

    @Processor('fresh')
    class Known {
      @Process('known')
      known() {}
    }
    const { logger, warnings } = captureLogger();

    @Module({
      imports: [
        QueueModule.forRoot({
          connection: REDIS_URL,
          prefix: p,
          logger,
          unknownJobs: { maxWait: 2000, delay: 3000 },
        }),
        QueueModule.registerQueue({ name: 'fresh' }),
      ],
      providers: [Known],
    })
    class M {}
    await boot(M);
    const putBack = (id: string) =>
      warnings.some((w) => w.includes(`(id ${id})`) && w.includes('putting it back'));

    await until(() => putBack(stalled.id!));
    expect(await queue.getJobState(stalled.id!)).toBe('delayed');
    await until(() => putBack(delayed.id!), 5000);
    await Bun.sleep(100);
    expect(await queue.getJobState(delayed.id!)).toBe('delayed');
    await queue.close();
  }, 15_000);

  test('@Scheduled across app versions: no pruning at boot, ticks for missing methods are put back', async () => {
    const p = prefix();
    const runs: string[] = [];

    class OldJobs {
      @Scheduled({ every: 150 }, { name: 'a' })
      a() {
        runs.push('old:a');
      }
    }
    class NewJobs {
      @Scheduled({ every: 150 }, { name: 'a' })
      a() {
        runs.push('new:a');
      }
      @Scheduled({ every: 150 }, { name: 'b' })
      b() {
        runs.push('new:b');
      }
    }
    const { logger, errors } = captureLogger();
    const config = QueueModule.forRoot({
      connection: REDIS_URL,
      prefix: p,
      logger,
      unknownJobs: { maxWait: 60_000, delay: 50 },
    });

    @Module({ imports: [config], providers: [NewJobs] })
    class New {}
    @Module({ imports: [config], providers: [OldJobs] })
    class Old {}
    const app = await boot(New);

    await boot(Old); // the old version boots after the new one, as in a rollback
    await Bun.sleep(1200);
    const queue = app.get(QueueRegistry).getQueue('bunavel-scheduled')!;

    // The old instance didn't remove "b", and no tick failed.
    expect((await queue.getJobSchedulers()).map((s) => s.key).sort()).toEqual(['a', 'b']);
    expect(await queue.getJobCounts('failed')).toEqual({ failed: 0 });
    expect(errors).toEqual([]);
    expect(runs).toContain('new:b');
    expect(runs).not.toContain('old:b');
  });

  test('scheduler.queue separates apps sharing a Redis and a prefix', async () => {
    const p = prefix();
    const runs: string[] = [];

    class Billing {
      @Scheduled({ every: 150 })
      run() {
        runs.push('billing');
      }
    }
    class Mailer {
      @Scheduled({ every: 150 })
      run() {
        runs.push('mailer');
      }
    }
    const { logger, warnings } = captureLogger();

    @Module({
      imports: [
        QueueModule.forRoot({
          connection: REDIS_URL,
          prefix: p,
          logger,
          scheduler: { queue: 'billing-scheduled' },
        }),
      ],
      providers: [Billing],
    })
    class BillingApp {}
    @Module({
      imports: [
        QueueModule.forRoot({
          connection: REDIS_URL,
          prefix: p,
          logger,
          scheduler: { queue: 'mailer-scheduled', prune: true },
        }),
      ],
      providers: [Mailer],
    })
    class MailerApp {}
    await boot(BillingApp);
    await boot(MailerApp); // prune: true at boot only sees its own queue
    await Bun.sleep(600);
    expect(runs).toContain('billing');
    expect(runs).toContain('mailer');
    expect(warnings).toEqual([]);
  });

  test('@Scheduled: an unchanged scheduler is not re-applied on boot (immediately, limit)', async () => {
    const p = prefix();
    const runs: string[] = [];

    function version(pattern: string) {
      class Yearly {
        @Scheduled(pattern, { name: 'yearly', tz: 'UTC', immediately: true, limit: 5 })
        run() {
          runs.push(pattern);
        }
      }
      @Module({
        imports: [QueueModule.forRoot({ connection: REDIS_URL, prefix: p })],
        providers: [Yearly],
      })
      class M {}

      return M;
    }

    const first = await boot(version('0 0 1 1 *'));

    await until(() => runs.length === 1);
    const scheduler = await first
      .get(QueueRegistry)
      .getQueue('bunavel-scheduled')!
      .getJobScheduler('yearly');

    await first.close();

    const second = await boot(version('0 0 1 1 *'));

    await Bun.sleep(500);
    expect(runs).toEqual(['0 0 1 1 *']); // `immediately` didn't fire again
    const queue = second.get(QueueRegistry).getQueue('bunavel-scheduled')!;

    expect((await queue.getJobScheduler('yearly'))!.iterationCount).toBe(scheduler!.iterationCount);
    await second.close();

    // A changed schedule is applied.
    const third = await boot(version('0 0 2 1 *'));

    await until(() => runs.length === 2);
    expect(
      (await third.get(QueueRegistry).getQueue('bunavel-scheduled')!.getJobScheduler('yearly'))!
        .pattern,
    ).toBe('0 0 2 1 *');
  });

  test('re-decorated overrides replace the parent entry; classes listed in two modules count once', async () => {
    const events: string[] = [];
    const ticks: string[] = [];

    class Base {
      @Scheduled({ every: 60_000 })
      tick() {
        ticks.push('base');
      }
      @OnWorkerEvent('completed')
      done() {
        events.push('base:completed');
      }
    }
    @Processor('dedupe')
    class Child extends Base {
      process() {}
      @Scheduled({ every: 60_000 })
      override tick() {
        ticks.push('child');
      }
      @OnWorkerEvent('completed')
      override done() {
        events.push('child:completed');
      }
      // Stacked on one class: both stay.
      @OnWorkerEvent('active')
      @OnWorkerEvent('completed')
      both() {
        events.push('both');
      }
    }
    @QueueEventsListener('dedupe')
    class Listener {
      @OnQueueEvent('completed')
      completed() {
        events.push('queue:completed');
      }
    }
    class Sched {
      @Scheduled({ every: 60_000 })
      run() {
        ticks.push('sched');
      }
    }
    @Module({ providers: [Listener, Sched] })
    class A {}
    @Module({ providers: [Listener, Sched] })
    class B {}
    @Module({
      imports: [
        QueueModule.forRoot({ connection: REDIS_URL, prefix: prefix() }),
        QueueModule.registerQueue({ name: 'dedupe' }),
        A,
        B,
      ],
      providers: [Child],
    })
    class M {}
    const app = await boot(M);

    await until(() => ticks.length === 2); // first runs of Child.tick and Sched.run
    await app.get(queueToken('dedupe')).add('x', {});
    await until(() => events.includes('queue:completed'));
    await Bun.sleep(200);
    expect(ticks.sort()).toEqual(['child', 'sched']);
    expect(events.sort()).toEqual(['both', 'both', 'child:completed', 'queue:completed']);
  });

  test('a failed register() is rolled back and can be retried', async () => {
    const runs: string[] = [];
    let fail = true;
    const options = {
      get data() {
        if (fail) {
          fail = false;
          throw new Error('not yet');
        }

        return { ok: true };
      },
    };

    class Jobs {
      @Scheduled({ every: 60_000 }, options)
      run(job: Job) {
        runs.push(JSON.stringify(job.data));
      }
    }
    @Module({
      imports: [
        QueueModule.forRoot({ connection: REDIS_URL, prefix: prefix(), manualRegistration: true }),
      ],
      providers: [Jobs],
    })
    class M {}
    const app = await boot(M);
    const registry = app.get(QueueRegistry);

    await expect(registry.register()).rejects.toThrow('not yet');
    // Rolled back: the scheduler queue it made is gone, so a retry starts clean.
    expect(registry.registered).toBe(false);
    expect(registry.getQueue('bunavel-scheduled')).toBeUndefined();
    expect(registry.workers()).toEqual([]);
    await registry.register();
    expect(registry.registered).toBe(true);
    await until(() => runs.length === 1);
    expect(runs).toEqual(['{"ok":true}']);
  });

  test('shutdown waits for a job fetched just before close(), even before its handler starts', async () => {
    const log: string[] = [];

    @Processor('race')
    class Racer {
      async process(job: Job) {
        log.push(`start:${job.id}`);
        await Bun.sleep(3000); // longer than the 2 s grace for a stuck close
        log.push(`end:${job.id}`);
      }
    }
    const { logger, warnings } = captureLogger();
    const p = prefix();

    @Module({
      imports: [
        QueueModule.forRoot({ connection: REDIS_URL, prefix: p, logger, shutdownTimeout: 30_000 }),
        QueueModule.registerQueue({ name: 'race' }),
      ],
      providers: [Racer],
    })
    class M {}
    const app = await boot(M);

    await Bun.sleep(200); // the worker is blocked waiting for a job
    const job = await app.get(queueToken('race')).add('x', {});

    // No gap: the worker has fetched the job, but its handler hasn't started yet.
    await app.close();
    expect(log).toEqual([`start:${job.id}`, `end:${job.id}`]);
    const check = new Queue('race', { connection: { url: REDIS_URL }, prefix: p });

    expect(await check.getJobState(job.id!)).toBe('completed');
    await check.close();
    expect(warnings).toEqual([]);
  }, 20_000);

  for (const client of ['ioredis', 'bun'] as const)
    test(`after a cut job finishes, no connection is left and the process exits (${client})`, async () => {
      const p = prefix();
      const child = Bun.spawn(['bun', `${import.meta.dir}/fixtures/queue-exit.ts`], {
        env: {
          ...process.env,
          QUEUE_EXIT_REDIS_URL: REDIS_URL,
          QUEUE_EXIT_PREFIX: p,
          QUEUE_EXIT_CLIENT: client,
        },
        stdout: 'pipe',
        stderr: 'pipe',
      });
      const exited = await Promise.race([child.exited, Bun.sleep(10_000).then(() => 'hung')]);

      if (exited === 'hung') child.kill();

      const out = await new Response(child.stdout).text();

      expect(exited).toBe(0);
      const result = JSON.parse(out.trim().split('\n').pop()!);

      expect(result.log).toEqual(['start', 'end']);
      expect(result.running).toBeGreaterThan(0);
      expect(result.after).toBe(0);
    }, 20_000);

  test('shutdown is prompt when Redis is unreachable, and claims no active jobs when idle', async () => {
    const tcp = await proxy(REDIS_URL!);

    @Processor('idle')
    class Idle {
      process() {}
    }
    @QueueEventsListener('idle')
    class Listener {
      @OnQueueEvent('completed')
      completed() {}
    }
    const { logger, warnings } = captureLogger();

    @Module({
      imports: [
        QueueModule.forRoot({ connection: tcp.url, prefix: prefix(), logger }),
        QueueModule.registerQueue({ name: 'idle' }),
      ],
      providers: [Idle, Listener],
    })
    class M {}
    const app = await boot(M);

    tcp.stop();
    await Bun.sleep(200);
    const start = performance.now();

    await app.close();
    expect(performance.now() - start).toBeLessThan(7000);
    expect(warnings.filter((w) => w.includes('active job'))).toEqual([]);
  }, 15_000);

  test('connections: a full app opens 8 and closes them all', async () => {
    // Counted through a proxy: the Redis is shared, so a server-wide CLIENT LIST also counts
    // other tests' connections (still closing, or from another file running alongside).
    const px = redisProxy(REDIS_URL!);

    @Processor('conn')
    class Consumer {
      process() {}
    }
    @QueueEventsListener('conn')
    class Listener {
      @OnQueueEvent('completed')
      completed() {}
    }
    class Jobs {
      @Scheduled({ every: 60_000 })
      run() {}
    }
    @Module({
      imports: [
        QueueModule.forRoot({ connection: px.url, prefix: prefix() }),
        QueueModule.registerQueue({ name: 'conn' }),
        QueueModule.registerFlowProducer({ name: 'flows' }),
      ],
      providers: [Consumer, Listener, Jobs],
    })
    class M {}

    try {
      const app = await boot(M);

      await app.get(flowProducerToken('flows')).add({ name: 'x', queueName: 'conn' });
      // Queue 1, flow producer 1, worker 2 (BullMQ adds a blocking one), QueueEvents 1,
      // @Scheduled queue 1 and its worker 2.
      await until(() => px.connections >= 8);
      await Bun.sleep(300); // and no more open later
      expect(px.connections).toBe(8);
      await app.close();
      await until(() => px.connections === 0);
    } finally {
      px.stop();
    }
  });

  test('workers resume after their connections are killed; jobs in flight are retried (at-least-once)', async () => {
    const counts = new Map<string, number>();

    // Short lock/stall timings so jobs whose lock was lost with the connection come back fast.
    @Processor('resilient', { concurrency: 4, lockDuration: 1000, stalledInterval: 500 })
    class Consumer {
      async process(job: Job) {
        await Bun.sleep(2);
        counts.set(job.id!, (counts.get(job.id!) ?? 0) + 1);
      }
    }

    const { logger } = captureLogger(); // the dropped connections log errors
    // Through a proxy, so only this app's connections are killed: the Redis is shared, and a
    // server-wide CLIENT KILL would also cut other tests' connections.
    const px = redisProxy(REDIS_URL!);

    @Module({
      imports: [
        QueueModule.forRoot({ connection: px.url, prefix: prefix(), logger }),
        QueueModule.registerQueue({ name: 'resilient' }),
      ],
      providers: [Consumer],
    })
    class M {}
    const admin = new RedisClient(REDIS_URL!);

    try {
      const app = await boot(M);
      const queue = app.get(queueToken('resilient'));

      await queue.addBulk(Array.from({ length: 100 }, (_, i) => ({ name: 'j', data: { i } })));
      await px.kill(admin);
      // The producer's connection was cut too, and a command sent before the client notices
      // is rejected: retry, with job ids so a batch that did land isn't added twice.
      const second = Array.from({ length: 100 }, (_, i) => ({
        name: 'j',
        data: { i },
        opts: { jobId: `after-${i}` },
      }));

      await until(() =>
        queue.addBulk(second).then(
          () => true,
          () => false,
        ),
      );
      await until(async () => (await queue.getJobCounts('completed')).completed === 200, 15000);
      expect(counts.size).toBe(200);
      // Only jobs that were running when the connection dropped can run twice.
      expect([...counts.values()].filter((n) => n > 1).length).toBeLessThanOrEqual(4);
    } finally {
      admin.close();
      px.stop();
    }
  }, 20000);
});
