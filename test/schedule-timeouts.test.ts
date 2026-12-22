import { describe, expect, test } from 'bun:test';
import { Bunavel, Module } from 'bunavel';
import {
  ScheduleModule,
  SchedulerRegistry,
  Timeout,
  type ScheduleLogger,
  type ScheduledJob,
} from 'bunavel/schedule';

const silent: ScheduleLogger = { warn: () => {}, error: () => {} };

function createRegistry(): SchedulerRegistry {
  const registry = new SchedulerRegistry();

  registry.logger = silent;

  return registry;
}

async function finished(job: ScheduledJob): Promise<void> {
  while (job.active) await Bun.sleep(1);

  await job.idle();
}

function gate() {
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();

  const fn = () => {
    started.resolve();

    return release.promise;
  };

  return { fn, started: started.promise, release: release.resolve };
}

describe('a timeout added at runtime', () => {
  test('leaves the registry once it has run', async () => {
    const registry = createRegistry();
    const jobs = Array.from({ length: 100 }, (_, i) =>
      registry.addTimeout(`job-${i}`, 1, () => {}).start(),
    );

    expect(registry.list()).toHaveLength(100);
    await Promise.all(jobs.map(finished));
    expect(registry.list()).toEqual([]);
    expect(jobs.every((job) => job.runs === 1 && job.lastRun instanceof Date)).toBe(true);
  });

  test('frees its name by the time its run resolves', async () => {
    const registry = createRegistry();

    for (let i = 0; i < 3; i++) {
      const job = registry.addTimeout('feed-1', 1, () => {}).start();

      await finished(job);
      expect(job.runs).toBe(1);
    }
  });

  test('is removed after a failing run and keeps lastError', async () => {
    const registry = createRegistry();
    const job = registry.addTimeout('bad', 1, () => Promise.reject(new Error('nope'))).start();

    await finished(job);
    expect(registry.has('bad')).toBe(false);
    expect((job.lastError as Error).message).toBe('nope');
  });

  test('stays registered while its callback runs', async () => {
    const registry = createRegistry();
    const { fn, started, release } = gate();
    const job = registry.addTimeout('slow', 1, fn).start();

    await started;
    expect(job.active).toBe(false);
    expect(registry.get('slow')).toBe(job);
    release();
    await job.idle();
    expect(registry.has('slow')).toBe(false);
  });

  test('stays registered when run by hand before it fires', async () => {
    const registry = createRegistry();
    const job = registry.addTimeout('early', 30, () => {}).start();

    await job.run();
    expect(registry.get('early')).toBe(job);
    expect(job.active).toBe(true);
    await finished(job);
    expect(job.runs).toBe(2);
    expect(registry.has('early')).toBe(false);
  });

  test('that fires during a manual run is removed when that run settles', async () => {
    const registry = createRegistry();
    const { fn, release } = gate();
    const job = registry.addTimeout('busy', 1, fn).start();
    const run = job.run();

    while (job.active) await Bun.sleep(1);

    expect(job.skipped).toBe(1);
    expect(registry.get('busy')).toBe(job);
    release();
    await run;
    expect(registry.has('busy')).toBe(false);
  });

  test('stays registered when stopped before it fires, and can be resumed', async () => {
    const registry = createRegistry();
    const job = registry.addTimeout('paused', 5, () => {}).start();

    job.stop();
    await Bun.sleep(15);
    await job.run();
    expect(registry.get('paused')).toBe(job);
    await finished(job.start());
    expect(job.runs).toBe(2);
    expect(registry.has('paused')).toBe(false);
  });

  test('cannot re-add its own name while it runs', async () => {
    const registry = createRegistry();
    const job = registry
      .addTimeout('again', 1, () => registry.addTimeout('again', 1, () => {}))
      .start();

    await finished(job);
    expect((job.lastError as Error).message).toMatch(/named "again" already exists/);
    expect(registry.has('again')).toBe(false);
  });

  test('that deletes itself and re-adds its name leaves the new job registered', async () => {
    const registry = createRegistry();
    let next!: ScheduledJob;
    const job = registry
      .addTimeout('again', 1, () => {
        registry.delete('again');
        next = registry.addTimeout('again', 1000, () => {});
      })
      .start();

    await finished(job);
    expect(job.lastError).toBeUndefined();
    expect(registry.get('again')).toBe(next);
  });

  test('that starts itself again from its callback stays registered', async () => {
    const registry = createRegistry();
    const job: ScheduledJob = registry.addTimeout('repeat', 20, () => {
      if (job.runs === 1) job.start();
    });

    job.start();

    while (job.runs === 0) await Bun.sleep(1);

    await job.idle();
    expect(registry.get('repeat')).toBe(job);
    expect(job.active).toBe(true);
    await finished(job);
    expect(job.runs).toBe(2);
    expect(registry.has('repeat')).toBe(false);
  });

  test('whose restarted delay elapses while it still runs skips that run and is removed', async () => {
    const registry = createRegistry();
    const { fn, started, release } = gate();
    const job = registry.addTimeout('repeat', 1, fn).start();

    await started;
    job.start();

    while (job.active) await Bun.sleep(1);

    expect(registry.get('repeat')).toBe(job);
    release();
    await job.idle();
    expect([job.runs, job.skipped]).toEqual([1, 1]);
    expect(registry.has('repeat')).toBe(false);
  });

  test('that is started again and stopped while it runs stays registered', async () => {
    const registry = createRegistry();
    const { fn, started, release } = gate();
    const job = registry.addTimeout('repeat', 1, fn).start();

    await started;
    job.start().stop();
    release();
    await job.idle();
    expect(registry.get('repeat')).toBe(job);
  });
});

describe('start() on a timeout that has left the registry', () => {
  test.each(['finished', 'deleted'])('registers a %s job again', async (how) => {
    const registry = createRegistry();
    const job = registry.addTimeout('job', 5, () => {});

    if (how === 'finished') await finished(job.start());
    else registry.delete('job');

    expect(registry.has('job')).toBe(false);
    const { runs } = job;

    job.start();
    expect(registry.get('job')).toBe(job);
    registry.stopAll();
    expect(job.active).toBe(false);
    await Bun.sleep(15);
    expect(job.runs).toBe(runs);
  });

  test('throws, without starting, when another job has the name', async () => {
    const registry = createRegistry();
    const job = registry.addTimeout('job', 1, () => {}).start();

    await finished(job);
    const other = registry.addTimeout('job', 1000, () => {});

    expect(() => job.start()).toThrow(/named "job" already exists/);
    expect(job.active).toBe(false);
    expect(registry.get('job')).toBe(other);
  });

  test('run() does not register it', async () => {
    const registry = createRegistry();
    const job = registry.addTimeout('job', 1, () => {}).start();

    await finished(job);
    await job.run();
    expect(job.runs).toBe(2);
    expect(registry.has('job')).toBe(false);
  });
});

describe('shutdown', () => {
  test('waits for a fired timeout that is mid-run', async () => {
    const registry = createRegistry();
    const { fn, started, release } = gate();
    const job = registry.addTimeout('slow', 1, fn).start();

    await started;
    let closed = false;
    const closing = registry.beforeApplicationShutdown().then(() => (closed = true));

    await Bun.sleep(10);
    expect(closed).toBe(false);
    release();
    await closing;
    expect(job.running).toBe(false);
    expect(registry.has('slow')).toBe(false);
  });

  test('stops a job that a running callback starts during the wait', async () => {
    const registry = createRegistry();
    const { fn, started, release } = gate();
    const job: ScheduledJob = registry.addTimeout('repeat', 5, async () => {
      await fn();
      job.start();
    });

    job.start();
    await started;
    const closing = registry.beforeApplicationShutdown();

    release();
    await closing;
    expect(job.active).toBe(false);
    await Bun.sleep(15);
    expect(job.runs).toBe(1);
  });
});

test('a @Timeout() job stays registered after it has run', async () => {
  class Warmer {
    @Timeout(1, { name: 'warm' })
    warm() {}
  }
  @Module({ imports: [ScheduleModule.forRoot()], providers: [Warmer] })
  class M {}

  const app = await Bunavel.createApplicationContext(M);

  try {
    const registry = app.get(SchedulerRegistry);
    const job = registry.get('warm');

    await finished(job);
    expect(job.runs).toBe(1);
    expect(registry.get('warm')).toBe(job);
    expect(registry.list()).toEqual([job]);
  } finally {
    await app.close();
  }
});
