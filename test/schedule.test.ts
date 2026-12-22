import { afterEach, describe, expect, test } from 'bun:test';
import { Bunavel, InjectionToken, Module, inject, type Application } from 'bunavel';
import {
  Cron,
  Interval,
  ScheduleModule,
  SchedulerRegistry,
  Timeout,
  type ScheduleLogger,
} from 'bunavel/schedule';
import { listenLocal } from './fixtures/listen';

const sleep = (ms: number) => Bun.sleep(ms);

/** Captures scheduler logs instead of printing them. */
function captureLogger() {
  const warnings: string[] = [];
  const errors: Array<{ message: string; error: unknown }> = [];
  const logger: ScheduleLogger = {
    warn: (m) => warnings.push(m),
    error: (message, error) => errors.push({ message, error }),
  };

  return { logger, warnings, errors };
}

const apps: Application[] = [];

async function start(root: Parameters<typeof Bunavel.create>[0]): Promise<Application> {
  const app = await Bunavel.create(root);

  apps.push(app);
  await listenLocal(app, { reusePort: false });

  return app;
}

afterEach(async () => {
  while (apps.length) await apps.pop()!.close();
});

describe('decorated jobs', () => {
  test('@Interval runs repeatedly and stops on shutdown', async () => {
    class Ticker {
      count = 0;
      @Interval(15)
      tick() {
        this.count++;
      }
    }
    @Module({ imports: [ScheduleModule.forRoot()], providers: [Ticker] })
    class M {}

    const app = await start(M);

    await sleep(70);
    const ticker = app.get(Ticker);

    expect(ticker.count).toBeGreaterThanOrEqual(2);

    await apps.pop()!.close();
    const after = ticker.count;

    await sleep(40);
    expect(ticker.count).toBe(after);
  });

  test('@Timeout runs exactly once', async () => {
    class Once {
      count = 0;
      @Timeout(10, { name: 'once' })
      fire() {
        this.count++;
      }
    }
    @Module({ imports: [ScheduleModule.forRoot()], providers: [Once] })
    class M {}

    const app = await start(M);

    expect(app.get(SchedulerRegistry).get('once').active).toBe(true);
    await sleep(50);
    expect(app.get(Once).count).toBe(1);
    expect(app.get(SchedulerRegistry).get('once').active).toBe(false);
  });

  test('overlapping ticks are skipped, not stacked', async () => {
    const { logger, warnings } = captureLogger();

    class Slow {
      concurrent = 0;
      maxConcurrent = 0;
      @Interval(10, { name: 'slow' })
      async work() {
        this.concurrent++;
        this.maxConcurrent = Math.max(this.maxConcurrent, this.concurrent);
        await sleep(45);
        this.concurrent--;
      }
    }
    @Module({ imports: [ScheduleModule.forRoot({ logger })], providers: [Slow] })
    class M {}

    const app = await start(M);

    await sleep(100);
    expect(app.get(Slow).maxConcurrent).toBe(1);
    expect(app.get(SchedulerRegistry).get('slow').skipped).toBeGreaterThan(0);
    expect(warnings.some((w) => w.includes('"slow" is still running'))).toBe(true);
  });

  test('errors are logged with the job name and the job keeps running', async () => {
    const { logger, errors } = captureLogger();

    class Flaky {
      @Interval(10, { name: 'flaky' })
      boom() {
        throw new Error('kaboom');
      }
    }
    @Module({ imports: [ScheduleModule.forRoot({ logger })], providers: [Flaky] })
    class M {}

    const app = await start(M);

    await sleep(60);
    const job = app.get(SchedulerRegistry).get('flaky');

    expect(job.runs).toBeGreaterThanOrEqual(2);
    expect((job.lastError as Error).message).toBe('kaboom');
    expect(errors[0]!.message).toBe('"flaky" failed');
  });

  test('@Cron registers with Bun.cron, honours timeZone and runOnInit', async () => {
    class Reports {
      count = 0;
      @Cron('*/5 * * * *', { timeZone: 'UTC', runOnInit: true })
      build() {
        this.count++;
      }
    }
    @Module({ imports: [ScheduleModule.forRoot()], providers: [Reports] })
    class M {}

    const app = await start(M);

    await sleep(5);
    expect(app.get(Reports).count).toBe(1); // runOnInit

    const job = app.get(SchedulerRegistry).get('Reports.build'); // default name

    expect(job.kind).toBe('cron');
    expect(job.active).toBe(true);
    const next = job.nextRun()!;

    expect(next.getTime()).toBe(
      Bun.cron.parse('*/5 * * * *', Date.now(), { tz: 'UTC' })!.getTime(),
    );
    expect(next.getUTCMinutes() % 5).toBe(0);
  });

  test('an invalid cron expression fails boot with the job name', async () => {
    class Bad {
      @Cron('every tuesday', { name: 'bad-job' })
      run() {}
    }
    @Module({ imports: [ScheduleModule.forRoot()], providers: [Bad] })
    class M {}

    const app = await Bunavel.create(M);

    apps.push(app);
    await expect(listenLocal(app, { reusePort: false })).rejects.toThrow(
      /Scheduled job "bad-job": Invalid cron expression/,
    );
  });

  test.each([
    ['interval', 2 ** 31],
    ['timeout', Infinity],
  ] as const)('an oversized %s fails boot with the job name', async (kind, ms) => {
    class Bad {
      @((kind === 'interval' ? Interval : Timeout)(ms, { name: 'too-long' }))
      run() {}
    }
    @Module({ imports: [ScheduleModule.forRoot()], providers: [Bad] })
    class M {}

    const app = await Bunavel.create(M);

    apps.push(app);
    await expect(listenLocal(app, { reusePort: false })).rejects.toThrow(
      new RegExp(`Scheduled job "too-long": ${kind} must be at most`),
    );
  });

  test('duplicate job names are rejected', async () => {
    class A {
      @Interval(1000, { name: 'dup' })
      a() {}
    }
    class B {
      @Interval(1000, { name: 'dup' })
      b() {}
    }
    @Module({ imports: [ScheduleModule.forRoot()], providers: [A, B] })
    class M {}

    const app = await Bunavel.create(M);

    apps.push(app);
    await expect(listenLocal(app, { reusePort: false })).rejects.toThrow(
      /named "dup" already exists/,
    );
  });

  test('decorated methods on controllers-less modules in imported modules are discovered', async () => {
    class Inner {
      hits = 0;
      @Interval(10)
      hit() {
        this.hits++;
      }
    }
    @Module({ providers: [Inner], exports: [Inner] })
    class InnerModule {}
    @Module({ imports: [ScheduleModule.forRoot(), InnerModule] })
    class Root {}

    const app = await start(Root);

    await sleep(40);
    expect(app.get(Inner).hits).toBeGreaterThanOrEqual(1);
  });

  test('a useValue provider without a constructor is skipped', async () => {
    class Job {
      @Interval(1000, { name: 'still-found' })
      run() {}
    }
    @Module({
      imports: [ScheduleModule.forRoot()],
      providers: [Job, { provide: new InjectionToken<object>('V'), useValue: Object.create(null) }],
    })
    class M {}

    const app = await start(M);

    expect(app.get(SchedulerRegistry).has('still-found')).toBe(true);
  });
});

describe('enabled', () => {
  test('enabled: false registers each kind of job without starting it', async () => {
    class Jobs {
      ran: string[] = [];
      @Cron('* * * * *', { name: 'cron', enabled: false, runOnInit: true })
      cron() {
        this.ran.push('cron');
      }
      @Interval(5, { name: 'interval', enabled: false })
      interval() {
        this.ran.push('interval');
      }
      @Timeout(5, { name: 'timeout', enabled: false })
      timeout() {
        this.ran.push('timeout');
      }
      @Timeout(5, { name: 'other' })
      other() {
        this.ran.push('other');
      }
    }
    @Module({ imports: [ScheduleModule.forRoot()], providers: [Jobs] })
    class M {}

    const app = await start(M);
    const registry = app.get(SchedulerRegistry);

    await sleep(40);
    expect(registry.list().map((j) => j.name)).toEqual(['cron', 'interval', 'timeout', 'other']);
    expect(app.get(Jobs).ran).toEqual(['other']);

    for (const name of ['cron', 'interval', 'timeout']) {
      const job = registry.get(name);

      expect(job.active).toBe(false);
      expect(job.nextRun()).toBeNull();
      expect(job.runs).toBe(0);
    }
  });

  test('a disabled job can be run once, and started later', async () => {
    class Jobs {
      ran: string[] = [];
      @Cron('0 0 1 1 *', { name: 'cron', enabled: false, runOnInit: true })
      cron() {
        this.ran.push('cron');
      }
      @Interval(10, { name: 'interval', enabled: false })
      interval() {
        this.ran.push('interval');
      }
      @Timeout(10, { name: 'timeout', enabled: false })
      timeout() {
        this.ran.push('timeout');
      }
    }
    @Module({ imports: [ScheduleModule.forRoot()], providers: [Jobs] })
    class M {}

    const app = await start(M);
    const registry = app.get(SchedulerRegistry);
    const { ran } = app.get(Jobs);

    for (const job of registry.list()) {
      await job.run();
      expect(job.active).toBe(false);
    }

    expect(ran).toEqual(['cron', 'interval', 'timeout']);

    for (const job of registry.list()) {
      job.start();
      expect(job.active).toBe(true);
      expect(job.nextRun()).toBeInstanceOf(Date);
    }

    await sleep(60);
    expect(registry.get('cron').runs).toBe(1);
    expect(registry.get('interval').runs).toBeGreaterThanOrEqual(2);
    expect(registry.get('timeout').runs).toBe(2);
    expect(registry.get('timeout').active).toBe(false);

    await apps.pop()!.close();
    expect(registry.list().some((j) => j.active)).toBe(false);
  });

  test('a disabled job can be started from onApplicationBootstrap, not onModuleInit', async () => {
    let registeredOnInit: boolean | undefined;

    class Jobs {
      @Interval(60_000, { name: 'job', enabled: false })
      job() {}
    }
    @Module({ providers: [Jobs] })
    class Feature {}
    @Module({ imports: [ScheduleModule.forRoot(), Feature] })
    class M {
      private readonly registry = inject(SchedulerRegistry);

      onModuleInit() {
        registeredOnInit = this.registry.has('job');
      }

      onApplicationBootstrap() {
        this.registry.get('job').start();
      }
    }

    const app = await start(M);

    expect(registeredOnInit).toBe(false);
    expect(app.get(SchedulerRegistry).get('job').active).toBe(true);
  });

  test.each([true, undefined])('enabled: %p starts the job', async (enabled) => {
    class Jobs {
      @Cron('0 0 1 1 *', { enabled, runOnInit: true })
      cron() {}
      @Interval(60_000, { enabled })
      interval() {}
      @Timeout(60_000, { enabled })
      timeout() {}
    }
    @Module({ imports: [ScheduleModule.forRoot()], providers: [Jobs] })
    class M {}

    const registry = (await start(M)).get(SchedulerRegistry);

    expect(registry.list().map((j) => j.active)).toEqual([true, true, true]);
    expect(registry.get('Jobs.cron').runs).toBe(1);
  });

  test.each([
    ['cron', Cron('every tuesday', { name: 'bad', enabled: false }), /"bad": Invalid cron/],
    ['interval', Interval(0, { name: 'bad', enabled: false }), /"bad": interval must be/],
    ['timeout', Timeout(Infinity, { name: 'bad', enabled: false }), /"bad": timeout must be/],
  ] as const)('a disabled %s with an invalid schedule fails boot', async (_kind, job, message) => {
    class Bad {
      @job
      run() {}
    }
    @Module({ imports: [ScheduleModule.forRoot()], providers: [Bad] })
    class M {}

    const app = await Bunavel.create(M);

    apps.push(app);
    await expect(listenLocal(app, { reusePort: false })).rejects.toThrow(message);
  });

  test('a disabled job still takes its name', async () => {
    class Jobs {
      @Interval(1000, { name: 'dup', enabled: false })
      a() {}
      @Interval(1000, { name: 'dup' })
      b() {}
    }
    @Module({ imports: [ScheduleModule.forRoot()], providers: [Jobs] })
    class M {}

    const app = await Bunavel.create(M);

    apps.push(app);
    await expect(listenLocal(app, { reusePort: false })).rejects.toThrow(
      /named "dup" already exists/,
    );
  });
});

describe('SchedulerRegistry', () => {
  test('is injectable and supports dynamic jobs, stop/start, list and delete', async () => {
    class Jobs {
      private readonly registry = inject(SchedulerRegistry);
      count = 0;
      addHeartbeat() {
        return this.registry.addInterval('heartbeat', 10, () => {
          this.count++;
        });
      }
    }
    @Module({ imports: [ScheduleModule.forRoot()], providers: [Jobs] })
    class M {}

    const app = await start(M);
    const jobs = app.get(Jobs);
    const registry = app.get(SchedulerRegistry);

    const job = jobs.addHeartbeat().start();

    expect(registry.list().map((j) => j.name)).toEqual(['heartbeat']);
    expect(job.nextRun()).toBeInstanceOf(Date);
    await sleep(35);
    expect(jobs.count).toBeGreaterThanOrEqual(1);

    job.stop();
    expect(job.active).toBe(false);
    expect(job.nextRun()).toBeNull();
    const stopped = jobs.count;

    await sleep(30);
    expect(jobs.count).toBe(stopped);

    job.start();
    await sleep(30);
    expect(jobs.count).toBeGreaterThan(stopped);

    expect(registry.delete('heartbeat')).toBe(true);
    expect(registry.has('heartbeat')).toBe(false);
    expect(() => registry.get('heartbeat')).toThrow(/No scheduled job named "heartbeat"/);
  });

  test('manual run() never rejects and validates timer values', async () => {
    const registry = new SchedulerRegistry();

    registry.logger = captureLogger().logger;
    const job = registry.addTimeout('manual', 1000, () => Promise.reject(new Error('nope')));

    await expect(job.run()).resolves.toBeUndefined();
    expect((job.lastError as Error).message).toBe('nope');
    expect(() => registry.addInterval('zero', 0, () => {})).toThrow(
      /positive number of milliseconds/,
    );
    expect(() => registry.addInterval('max', 2 ** 31 - 1, () => {})).not.toThrow();
    expect(() => registry.addInterval('overflow', 2 ** 31, () => {})).toThrow(
      /at most 2147483647 ms .*use @Cron\(\) or addCron\(\)/,
    );
    expect(() => registry.addTimeout('forever', Infinity, () => {})).toThrow(
      /at most 2147483647 ms .*use a delayed queue job/,
    );
    expect(() => registry.addInterval('half', 0.5, () => {})).toThrow(/at least 1\)/);
    expect(() => registry.addCron('badcron', '61 * * * *', () => {})).toThrow(
      /Scheduled job "badcron"/,
    );
  });
});

describe('shutdown', () => {
  test('close() waits for a job that is mid-run before finishing', async () => {
    const events: string[] = [];

    class Flusher {
      @Timeout(5)
      async flush() {
        events.push('start');
        await sleep(60);
        events.push('end');
      }
    }
    @Module({
      imports: [ScheduleModule.forRoot({ logger: captureLogger().logger })],
      providers: [Flusher],
    })
    class M {}
    const app = await Bunavel.create(M);

    await listenLocal(app, { reusePort: false });
    await sleep(20);
    expect(events).toEqual(['start']);
    await app.close();
    expect(events).toEqual(['start', 'end']);
  });

  test('the wait is bounded by shutdownTimeout and logs what is still running', async () => {
    const { logger, warnings } = captureLogger();
    let release!: () => void;
    const never = new Promise<void>((r) => (release = r));

    class Stuck {
      @Timeout(5, { name: 'stuck' })
      async hang() {
        await never;
      }
    }
    @Module({
      imports: [ScheduleModule.forRoot({ logger, shutdownTimeout: 30 })],
      providers: [Stuck],
    })
    class M {}
    const app = await Bunavel.create(M);

    await listenLocal(app, { reusePort: false });
    await sleep(15);
    const started = performance.now();

    await app.close();
    expect(performance.now() - started).toBeLessThan(500);
    expect(warnings.some((w) => w.includes('timed out after 30ms') && w.includes('stuck'))).toBe(
      true,
    );
    release();
  });
});
