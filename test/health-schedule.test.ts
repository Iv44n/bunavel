import { afterEach, describe, expect, setSystemTime, test } from 'bun:test';
import { Bunavel, Module, type Application, type Class } from 'bunavel';
import {
  HealthCheckService,
  HealthModule,
  scheduleCheck,
  type HealthCheckResult,
  type ScheduleCheckOptions,
} from 'bunavel/health';
import { LocksModule, OnOneInstance, memoryLockStore } from 'bunavel/locks';
import { Cron, Interval, ScheduleModule, SchedulerRegistry, Timeout } from 'bunavel/schedule';

const HOUR = 3_600_000;
const T0 = new Date('2026-01-01T00:00:00.000Z');
const quiet = { debug() {}, warn() {}, error() {} };
const apps: Application[] = [];

afterEach(async () => {
  setSystemTime();

  while (apps.length) await apps.pop()!.close();
});

async function boot(providers: Class[] = [], imports: unknown[] = []) {
  @Module({
    imports: [
      ScheduleModule.forRoot({ logger: quiet }),
      HealthModule.forRoot({ logger: false }),
      ...(imports as Class[]),
    ],
    providers,
  })
  class M {}
  const app = await Bunavel.create(M);

  apps.push(app);
  await app.init();

  return {
    app,
    registry: app.get(SchedulerRegistry),
    check: (options?: ScheduleCheckOptions) =>
      app.get(HealthCheckService).check([scheduleCheck(options)]),
  };
}

const jobsOf = (result: HealthCheckResult, name = 'schedule') =>
  result.details[name]!.jobs as Record<
    string,
    { status: string; lastRun?: string; message?: string }
  >;

describe('scheduleCheck', () => {
  test('is up for scheduled jobs of every kind that have not run yet', async () => {
    class Jobs {
      @Cron('0 3 * * *', { name: 'nightly' })
      nightly() {}
      @Interval(HOUR, { name: 'hourly' })
      hourly() {}
      @Timeout(HOUR, { name: 'later' })
      later() {}
    }
    const { check } = await boot([Jobs]);

    expect(await check()).toMatchObject({
      status: 'ok',
      info: {
        schedule: {
          status: 'up',
          jobs: { nightly: { status: 'up' }, hourly: { status: 'up' }, later: { status: 'up' } },
        },
      },
    });
  });

  test('no registered job is up', async () => {
    const { check } = await boot();

    expect((await check()).info.schedule).toEqual({ status: 'up', jobs: {} });
  });

  test('a stopped, never started or missing job is down; the others keep their state', async () => {
    const { registry, check } = await boot();

    registry.addInterval('fine', HOUR, () => {}).start();
    registry.addInterval('stopped', HOUR, () => {}).start();
    registry.addCron('unstarted', '0 3 * * *', () => {});
    registry.get('stopped').stop();
    const result = await check({ jobs: ['fine', 'stopped', 'unstarted', 'gone'] });

    expect(result.status).toBe('error');
    expect(result.error.schedule).toEqual({
      status: 'down',
      message: '3 job(s) down: stopped, unstarted, gone',
      jobs: {
        fine: { status: 'up' },
        stopped: { status: 'down', message: 'not scheduled' },
        unstarted: { status: 'down', message: 'not scheduled' },
        gone: { status: 'down', message: 'not registered' },
      },
    });
    registry.get('stopped').start();
    expect((await check({ jobs: ['stopped'] })).status).toBe('ok');
  });

  test('`jobs` leaves the other jobs out', async () => {
    const { registry, check } = await boot();

    registry.addInterval('watched', HOUR, () => {}).start();
    registry.addInterval('ignored', HOUR, () => {});
    const result = await check({ name: 'jobs', jobs: ['watched'] });

    expect(result.status).toBe('ok');
    expect(jobsOf(result, 'jobs')).toEqual({ watched: { status: 'up' } });
  });

  test('is down after a failed run, without its error, until a run succeeds', async () => {
    setSystemTime(T0);
    const { registry, check } = await boot();
    let work: () => unknown = () => Promise.reject(new Error('row 42 of ana@example.com'));
    const job = registry.addInterval('sync', HOUR, () => work()).start();

    await job.run();
    const failed = await check();

    expect(jobsOf(failed)).toEqual({
      sync: { status: 'down', lastRun: T0.toISOString(), message: 'last run failed' },
    });
    expect(JSON.stringify(failed)).not.toContain('ana@example.com');

    const gate = Promise.withResolvers<void>();

    work = () => gate.promise;
    const running = job.run();

    expect((await check()).status).toBe('error');
    gate.resolve();
    await running;
    expect((await check()).status).toBe('ok');
    expect(job.lastError).toBeInstanceOf(Error);
  });

  test('maxAgeMs counts from the start for a job that has not run, then from its last run', async () => {
    setSystemTime(T0);
    const { registry, check } = await boot();
    const job = registry.addCron('nightly', '0 3 * * *', () => {}).start();

    const at = async (ms: number) => {
      setSystemTime(new Date(T0.getTime() + ms));

      return jobsOf(await check({ maxAgeMs: 1000 })).nightly;
    };

    expect(await at(1000)).toEqual({ status: 'up' });
    expect(await at(1001)).toEqual({ status: 'down', message: 'no run for 1001ms > 1000ms' });
    await job.run();
    expect((await at(2001))!.status).toBe('up');
    expect((await at(2002))!.message).toBe('no run for 1001ms > 1000ms');
    expect((await check()).status).toBe('ok');

    job.stop();
    setSystemTime(new Date(T0.getTime() + HOUR));
    job.start();
    expect((await at(HOUR + 1000))!.status).toBe('up');
    expect((await at(HOUR + 1001))!.status).toBe('down');
  });

  test('a run in progress for longer than maxAgeMs is down', async () => {
    setSystemTime(T0);
    const { registry, check } = await boot();
    const gate = Promise.withResolvers<void>();
    const job = registry.addInterval('hung', HOUR, () => gate.promise).start();
    const running = job.run();

    expect((await check({ maxAgeMs: 1000 })).status).toBe('ok');
    setSystemTime(new Date(T0.getTime() + 5000));
    expect(jobsOf(await check({ maxAgeMs: 1000 })).hung!.message).toBe(
      'no run for 5000ms > 1000ms',
    );
    gate.resolve();
    await running;
  });

  test('a stale job whose last run failed reports both', async () => {
    setSystemTime(T0);
    const { registry, check } = await boot();
    const job = registry
      .addInterval('sync', HOUR, () => {
        throw new Error('boom');
      })
      .start();

    await job.run();
    setSystemTime(new Date(T0.getTime() + 11));
    expect(jobsOf(await check({ maxAgeMs: 10 })).sync!.message).toBe(
      'no run for 11ms > 10ms; last run failed',
    );
  });

  test('a finished timeout is up and has no age; one that failed or was stopped early is down', async () => {
    class Jobs {
      @Timeout(1, { name: 'done' })
      done() {}
      @Timeout(1, { name: 'failed' })
      failed() {
        throw new Error('boom');
      }
    }
    const { registry, check } = await boot([Jobs]);
    const done = registry.get('done');
    const failed = registry.get('failed');

    registry.addTimeout('pending', HOUR, () => {}).start();
    registry
      .addTimeout('cancelled', HOUR, () => {})
      .start()
      .stop();

    while (done.runs === 0 || failed.runs === 0) await Bun.sleep(2);

    await Promise.all([done.idle(), failed.idle()]);
    expect(done.active).toBe(false);
    setSystemTime(new Date(Date.now() + HOUR));
    const lastRun = expect.any(String);

    expect(jobsOf(await check({ maxAgeMs: 1000 }))).toEqual({
      done: { status: 'up', lastRun },
      failed: { status: 'down', lastRun, message: 'last run failed' },
      pending: { status: 'up' },
      cancelled: { status: 'down', message: 'not scheduled' },
    });
  });

  test('is per instance: a tick skipped by @OnOneInstance counts as a successful run', async () => {
    class Jobs {
      calls = 0;
      @Interval(HOUR, { name: 'export' })
      @OnOneInstance({ key: 'export' })
      async export() {
        this.calls++;
        throw new Error('boom');
      }
    }
    const store = memoryLockStore();
    const locks = () => LocksModule.forRoot({ store, logger: quiet });
    const owner = await boot([Jobs], [locks()]);
    const other = await boot([Jobs], [locks()]);

    await owner.registry.get('export').run();
    await other.registry.get('export').run();
    expect(owner.app.get(Jobs).calls).toBe(1);
    expect(other.app.get(Jobs).calls).toBe(0);
    expect(jobsOf(await owner.check()).export!.message).toBe('last run failed');
    expect(jobsOf(await other.check({ maxAgeMs: 1000 })).export!.status).toBe('up');
  });

  test('says ScheduleModule is missing, and rejects a bad maxAgeMs at boot', async () => {
    @Module({ imports: [HealthModule.forRoot({ logger: false })] })
    class M {}
    const app = await Bunavel.create(M);

    apps.push(app);
    expect((await app.get(HealthCheckService).check([scheduleCheck()])).error.schedule).toEqual({
      status: 'down',
      message: 'ScheduleModule is not registered',
    });

    for (const maxAgeMs of [-1, NaN, Infinity, '1000' as unknown as number])
      expect(() => scheduleCheck({ maxAgeMs })).toThrow(
        /scheduleCheck\(\): maxAgeMs must be a number >= 0/,
      );
  });
});
