import { afterEach, describe, expect, test } from 'bun:test';
import { Bunavel, Injectable, Module, Scope, inject, type Application, type Class } from 'bunavel';
import {
  LeaderElection,
  Lock,
  LockLostError,
  LockNotAcquiredError,
  LockStoreTimeoutError,
  Locks,
  LocksError,
  LocksModule,
  MemoryLockStore,
  OnOneInstance,
  WithoutOverlapping,
  memoryLockStore,
  type LeadershipLostReason,
  type LockContext,
  type LockStore,
  type LocksLogger,
  type LocksModuleOptions,
} from 'bunavel/locks';
import { Cron, Interval, ScheduleModule, SchedulerRegistry } from 'bunavel/schedule';
import { EventEmitter, EventsModule, OnEvent } from 'bunavel/events';

const sleep = (ms: number) => Bun.sleep(ms);

/** Polls until `check` holds; fails after `timeout` ms instead of racing a fixed wait. */
async function waitFor(check: () => boolean, what: string, timeout = 2000): Promise<void> {
  const deadline = performance.now() + timeout;

  while (!check()) {
    if (performance.now() > deadline) throw new Error(`Timed out waiting for ${what}`);

    await Bun.sleep(5);
  }
}

function captureLogger() {
  const debug: string[] = [];
  const warn: string[] = [];
  const error: string[] = [];
  const logger: LocksLogger = {
    debug: (m) => debug.push(m),
    warn: (m) => warn.push(m),
    error: (m) => error.push(m),
  };

  return { logger, debug, warn, error };
}

const apps: Application[] = [];

afterEach(async () => {
  while (apps.length) await apps.pop()!.close();
});

/** Boot an app (init included, so schedulers and elections start) and close it after the test. */
async function boot(
  options: LocksModuleOptions,
  providers: Class[] = [],
  extra: { schedule?: boolean; events?: boolean } = {},
): Promise<Application> {
  @Module({
    imports: [
      LocksModule.forRoot({ handoverGrace: 0, logger: captureLogger().logger, ...options }),
      ...(extra.schedule ? [ScheduleModule.forRoot()] : []),
      ...(extra.events ? [EventsModule.forRoot()] : []),
    ],
    providers,
  })
  class AppModule {}
  const app = await Bunavel.create(AppModule);

  apps.push(app);
  await app.init();

  return app;
}

async function close(app: Application) {
  apps.splice(apps.indexOf(app), 1);
  await app.close();
}

/** A memory store whose calls can be made to refuse renewals or hang. */
class ControlledStore implements LockStore {
  readonly inner = new MemoryLockStore();
  refuseRenew = false;
  hang = false;
  acquireDelay = 0;
  releases: string[] = [];
  private never = new Promise<never>(() => {});
  async acquire(key: string, owner: string, ttl: number) {
    if (this.hang) return this.never;

    if (this.acquireDelay) await sleep(this.acquireDelay);

    return this.inner.acquire(key, owner, ttl);
  }
  async renew(key: string, owner: string, ttl: number) {
    if (this.hang) return this.never;

    if (this.refuseRenew) return false;

    return this.inner.renew(key, owner, ttl);
  }
  async release(key: string, owner: string) {
    if (this.hang) return this.never;

    this.releases.push(key);

    return this.inner.release(key, owner);
  }
}

describe('Locks.acquire / withLock', () => {
  test('acquire, refuse, release, re-acquire with a greater fencing token', async () => {
    const app = await boot({});
    const locks = app.get(Locks);
    const a = await locks.acquire('orders');

    expect(a).toBeInstanceOf(Lock);
    expect(a!.key).toBe('orders');
    expect(a!.held).toBe(true);
    expect(a!.fencingToken).toBeGreaterThan(0);
    expect(locks.heldKeys).toEqual(['orders']);
    expect(await locks.acquire('orders')).toBeNull();
    expect(await a!.release()).toBe(true);
    expect(await a!.release()).toBe(false);
    expect(a!.held).toBe(false);
    const b = await locks.acquire('orders');

    expect(b!.fencingToken).toBeGreaterThan(a!.fencingToken);
    await b!.release();
    expect(locks.heldKeys).toEqual([]);
  });

  test('wait retries until the holder releases; a short wait gives up with null', async () => {
    const app = await boot({});
    const locks = app.get(Locks);
    const first = await locks.acquire('w');

    setTimeout(() => void first!.release(), 120);
    expect(await locks.acquire('w', { wait: 30 })).toBeNull();
    const started = performance.now();
    const second = await locks.acquire('w', { wait: '2s' });

    expect(second).not.toBeNull();
    expect(performance.now() - started).toBeGreaterThanOrEqual(60);
    await second!.release();
  });

  test('withLock runs, releases, and rejects with LockNotAcquiredError when taken', async () => {
    const app = await boot({});
    const locks = app.get(Locks);

    expect(await locks.withLock('job', (lock) => lock.fencingToken > 0)).toBe(true);
    await expect(
      locks.withLock('job', () => {
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(locks.heldKeys).toEqual([]);
    const holder = await locks.acquire('job');
    const error = await locks.withLock('job', () => 1, { wait: 40 }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(LockNotAcquiredError);
    expect(error).toBeInstanceOf(LocksError);
    expect(error).toMatchObject({ key: 'job', waitMs: 40 });
    await holder!.release();
  });

  test('await using releases at the end of the block', async () => {
    const app = await boot({});
    const locks = app.get(Locks);

    {
      await using lock = await locks.acquire('scoped');
      expect(lock?.held).toBe(true);
    }

    expect(locks.heldKeys).toEqual([]);
  });

  test('an aborted signal stops waiting and rejects with its reason', async () => {
    const app = await boot({});
    const locks = app.get(Locks);
    const holder = await locks.acquire('sig');
    const controller = new AbortController();

    setTimeout(() => controller.abort(new Error('stop waiting')), 50);
    await expect(locks.acquire('sig', { wait: '5s', signal: controller.signal })).rejects.toThrow(
      'stop waiting',
    );
    await expect(
      locks.acquire('sig', { signal: AbortSignal.abort(new Error('already')) }),
    ).rejects.toThrow('already');
    await holder!.release();
  });

  test('renewal keeps a lock held well past its ttl', async () => {
    const store = memoryLockStore();
    const app = await boot({ store, ttl: 90 });
    const locks = app.get(Locks);
    const lock = await locks.acquire('renewed');

    await sleep(400);
    expect(lock!.held).toBe(true);
    expect(lock!.signal.aborted).toBe(false);
    expect((await store.acquire('renewed', 'intruder', 1000)).acquired).toBe(false);
    await lock!.release();
  });

  test('a refused renewal aborts the signal with LockLostError (renewal)', async () => {
    const store = new ControlledStore();
    const log = captureLogger();
    const app = await boot({ store, ttl: 90, logger: log.logger });
    const lock = (await app.get(Locks).acquire('lost'))!;

    store.refuseRenew = true;
    await sleep(80);
    expect(lock.signal.aborted).toBe(true);
    expect(lock.held).toBe(false);
    const reason = lock.signal.reason as LockLostError;

    expect(reason).toBeInstanceOf(LockLostError);
    expect(reason).toMatchObject({
      key: 'lost',
      fencingToken: lock.fencingToken,
      detectedBy: 'renewal',
    });
    expect(log.warn.join('\n')).toContain('refused its renewal');
    expect(app.get(Locks).heldKeys).toEqual([]);
  });

  test('an unreachable store aborts the signal at the ttl deadline (deadline)', async () => {
    const store = new ControlledStore();
    const app = await boot({ store, ttl: 120, storeTimeout: 30 });
    const lock = (await app.get(Locks).acquire('deadline'))!;
    const started = performance.now();

    store.hang = true;
    const reason = await new Promise<unknown>((resolve) =>
      lock.signal.addEventListener('abort', () => resolve(lock.signal.reason)),
    );

    expect(reason).toMatchObject({ detectedBy: 'deadline' });
    expect(performance.now() - started).toBeLessThan(200);
    store.hang = false;
  });

  test('storeTimeout bounds a store call, and a late grant is handed back', async () => {
    const store = new ControlledStore();

    store.acquireDelay = 80;
    const app = await boot({ store, storeTimeout: 20 });
    const error = await app
      .get(Locks)
      .acquire('slow')
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(LockStoreTimeoutError);
    expect(error).toMatchObject({ key: 'slow', method: 'acquire', timeoutMs: 20 });
    await sleep(120);
    expect(store.releases).toEqual(['slow']);
    expect((await store.inner.acquire('slow', 'next', 1000)).acquired).toBe(true);
  });

  test('bad keys and durations throw', async () => {
    const app = await boot({});
    const locks = app.get(Locks);

    await expect(locks.acquire('')).rejects.toThrow(TypeError);
    await expect(locks.acquire('k', { ttl: 0 })).rejects.toThrow(RangeError);
    // @ts-expect-error a unit is required
    await expect(locks.acquire('k', { ttl: '5' })).rejects.toThrow(RangeError);
    await expect(locks.acquire('k', { wait: -1 })).rejects.toThrow(RangeError);
    const lock = await locks.acquire('k', { ttl: '1.5s', wait: 0 });

    expect(lock?.held).toBe(true);
    await lock?.release();
  });

  test('after shutdown, held locks are released (signal aborted) and acquire rejects', async () => {
    const store = memoryLockStore();
    const app = await boot({ store });
    const locks = app.get(Locks);
    const lock = (await locks.acquire('held-at-close'))!;

    await close(app);
    expect(lock.signal.aborted).toBe(true);
    expect(lock.signal.reason).toMatchObject({ detectedBy: 'shutdown' });
    expect(store.size).toBe(0);
    await expect(locks.acquire('again')).rejects.toThrow(LocksError);
  });
});

describe('@OnOneInstance / @WithoutOverlapping', () => {
  test('stacked with @Interval: one of two app instances runs the ticks', async () => {
    class Ticker {
      runs = 0;
      tokens: number[] = [];
      @Interval(20)
      @OnOneInstance({ key: 'ticker', ttl: 300, context: true })
      async tick(lock?: LockContext) {
        this.runs++;
        this.tokens.push(lock!.fencingToken);
      }
    }
    const store = memoryLockStore();
    const logA = captureLogger();
    const logB = captureLogger();
    const a = await boot({ store, logger: logA.logger }, [Ticker], { schedule: true });
    const b = await boot({ store, logger: logB.logger }, [Ticker], { schedule: true });

    await sleep(200);
    const ra = a.get(Ticker).runs;
    const rb = b.get(Ticker).runs;

    expect(ra + rb).toBeGreaterThanOrEqual(4);
    expect(Math.min(ra, rb)).toBe(0);
    const owner = ra > 0 ? a : b;

    // The lease is sticky: one token for every run.
    expect(new Set(owner.get(Ticker).tokens).size).toBe(1);
    const skipped = ra > 0 ? logB.debug : logA.debug;

    expect(
      skipped.some((m) => m.includes('Ticker.tick skipped: another instance owns "ticker"')),
    ).toBe(true);
  });

  test('stacked with @Cron: concurrent ticks on two instances run once; the lease is handed over on close', async () => {
    class Report {
      runs: number[] = [];
      @Cron('0 3 * * *', { name: 'nightly' })
      @OnOneInstance({ context: true })
      async nightly(lock?: LockContext) {
        this.runs.push(lock!.fencingToken);
        await sleep(10);
      }
    }
    const store = memoryLockStore();
    const a = await boot({ store }, [Report], { schedule: true });
    const b = await boot({ store }, [Report], { schedule: true });

    // Fire the same tick on both instances, as their schedulers would.
    for (let i = 0; i < 5; i++) {
      await Promise.all([
        a.get(SchedulerRegistry).get('nightly').run(),
        b.get(SchedulerRegistry).get('nightly').run(),
      ]);
    }

    const [ownerApp, other] = a.get(Report).runs.length > 0 ? [a, b] : [b, a];

    expect(ownerApp.get(Report).runs).toHaveLength(5);
    expect(other.get(Report).runs).toHaveLength(0);
    const token = ownerApp.get(Report).runs[0]!;

    await close(ownerApp);
    await other.get(SchedulerRegistry).get('nightly').run();
    expect(other.get(Report).runs).toHaveLength(1);
    expect(other.get(Report).runs[0]!).toBeGreaterThan(token);
  });

  test('a dead owner is replaced after its lease expires', async () => {
    class Job {
      runs = 0;
      @OnOneInstance({ key: 'dead-owner', ttl: 100 })
      async run() {
        this.runs++;
      }
    }
    const shared = memoryLockStore();
    const frozen = new ControlledStore();
    // A's store forwards to the shared one until it "dies" (every call hangs).
    const aStore: LockStore = {
      acquire: (k, o, t) => (frozen.hang ? new Promise(() => {}) : shared.acquire(k, o, t)),
      renew: (k, o, t) => (frozen.hang ? new Promise(() => {}) : shared.renew(k, o, t)),
      release: (k, o) => (frozen.hang ? new Promise(() => {}) : shared.release(k, o)),
    };
    const a = await boot({ store: aStore, storeTimeout: 30, shutdownTimeout: 0 }, [Job]);
    const b = await boot({ store: shared }, [Job]);

    await a.get(Job).run();
    await b.get(Job).run();
    expect([a.get(Job).runs, b.get(Job).runs]).toEqual([1, 0]);
    frozen.hang = true;
    await sleep(160);
    await b.get(Job).run();
    expect(b.get(Job).runs).toBe(1);
    frozen.hang = false;
  });

  test('@WithoutOverlapping: one run at a time across instances; skipped calls resolve undefined', async () => {
    class Exporter {
      active = 0;
      maxActive = 0;
      runs: number[] = [];
      @WithoutOverlapping({ context: true })
      async export(lock?: LockContext): Promise<string | undefined> {
        this.active++;
        this.maxActive = Math.max(this.maxActive, this.active);
        this.runs.push(lock!.fencingToken);
        await sleep(40);
        this.active--;

        return 'done';
      }
    }
    const store = memoryLockStore();
    const a = await boot({ store }, [Exporter]);
    const b = await boot({ store }, [Exporter]);
    const results = await Promise.all([
      a.get(Exporter).export(),
      b.get(Exporter).export(),
      a.get(Exporter).export(),
    ]);

    expect(results.filter((r) => r === 'done')).toHaveLength(1);
    expect(results.filter((r) => r === undefined)).toHaveLength(2);
    // Released after the run: the next call (on either instance) runs, with a new token.
    expect(await b.get(Exporter).export()).toBe('done');
    const tokens = [...a.get(Exporter).runs, ...b.get(Exporter).runs];

    expect(tokens).toHaveLength(2);
    expect(tokens[1]!).toBeGreaterThan(tokens[0]!);
    expect(a.get(Exporter).maxActive + b.get(Exporter).maxActive).toBeLessThanOrEqual(2);
    expect(store.size).toBe(0);
  });

  test('stacked decorators share one key: lease "<key>:owner" and run lock "<key>"', async () => {
    let release!: () => void;

    class Both {
      seen: LockContext | undefined;
      @OnOneInstance({ key: 'shared-key', context: true })
      @WithoutOverlapping({ context: true })
      async work(lock?: LockContext) {
        this.seen = lock;
        await new Promise<void>((r) => (release = r));
      }
    }
    const store = memoryLockStore();
    const app = await boot({ store }, [Both]);
    const running = app.get(Both).work();

    await sleep(10);
    expect((await store.acquire('shared-key:owner', 'x', 1000)).acquired).toBe(false);
    expect((await store.acquire('shared-key', 'x', 1000)).acquired).toBe(false);
    // The context is the run lock's.
    expect(app.get(Both).seen?.key).toBe('shared-key');
    // Overlapping call on the owner: skipped by the run lock.
    expect(await app.get(Both).work()).toBeUndefined();
    release();
    await running;
    expect((await store.acquire('shared-key', 'x', 1000)).acquired).toBe(true);
    expect((await store.acquire('shared-key:owner', 'x', 1000)).acquired).toBe(false);
  });

  test("the context fills the method's optional last parameter; callers' arguments are untouched", async () => {
    class Svc {
      calls: unknown[][] = [];
      @WithoutOverlapping({ key: 'ctx-1', context: true })
      async withCtx(id: string, lock?: LockContext) {
        this.calls.push([id, lock?.key]);
      }
      @WithoutOverlapping({ key: 'ctx-2' })
      async noCtx(id: string, n: number) {
        this.calls.push([id, n]);
      }
      @WithoutOverlapping({ key: 'ctx-3', context: true })
      async onlyCtx(lock?: LockContext) {
        this.calls.push([lock?.fencingToken !== undefined]);
      }
    }
    const app = await boot({}, [Svc]);
    const svc = app.get(Svc);

    await svc.withCtx('a');
    await svc.withCtx('b', undefined);
    await svc.noCtx('c', 3);
    await svc.onlyCtx();
    expect(svc.calls).toEqual([['a', 'ctx-1'], ['b', 'ctx-1'], ['c', 3], [true]]);
  });

  test("losing the lease mid-run aborts the method's signal", async () => {
    const store = new ControlledStore();

    class Long {
      reason: unknown;
      @OnOneInstance({ ttl: 90, context: true })
      async run(lock?: LockContext) {
        store.refuseRenew = true;
        await new Promise((r) => lock!.signal.addEventListener('abort', r));
        this.reason = lock!.signal.reason;
      }
    }
    const app = await boot({ store }, [Long]);

    await app.get(Long).run();
    const first = app.get(Long).reason as LockLostError;

    expect(first).toBeInstanceOf(LockLostError);
    expect(app.get(Locks).heldKeys).toEqual([]);
    // Once the lost lease has expired in the store, the next call takes a new one.
    await sleep(100);
    const next = app.get(Long).run();

    await sleep(10);
    expect(app.get(Locks).heldKeys).toEqual(['Long.run:owner']);
    await next;
    expect((app.get(Long).reason as LockLostError).fencingToken).toBeGreaterThan(
      first.fencingToken,
    );
  });

  test('a decorated method on an object outside the app rejects', async () => {
    class Loose {
      @OnOneInstance()
      async run() {}
    }
    await expect(new Loose().run()).rejects.toThrow(
      /not a provider of an app that imports LocksModule/,
    );
  });

  test('shutdown waits for a running call, then releases its locks', async () => {
    let finished = false;

    class Slow {
      @OnOneInstance({ key: 'slow' })
      @WithoutOverlapping()
      async run() {
        await sleep(80);
        finished = true;
      }
    }
    const store = memoryLockStore();
    const app = await boot({ store }, [Slow]);
    const run = app.get(Slow).run();

    await sleep(5);
    await close(app);
    expect(finished).toBe(true);
    await run;
    expect(store.size).toBe(0);
    // New calls after shutdown are skipped.
    expect(await app.get(Slow).run()).toBeUndefined();
  });

  test('handoverGrace keeps a just-used lease briefly, so a late tick elsewhere skips', async () => {
    class Tick {
      runs = 0;
      @OnOneInstance({ key: 'grace' })
      async run() {
        this.runs++;
      }
    }
    const store = memoryLockStore();
    const a = await boot({ store, handoverGrace: 150 }, [Tick]);
    const b = await boot({ store }, [Tick]);

    await a.get(Tick).run();
    const closing = close(a);

    await sleep(40);
    await b.get(Tick).run(); // the same tick, fired late on b
    expect(b.get(Tick).runs).toBe(0);
    await closing;
    await b.get(Tick).run(); // the next tick
    expect(b.get(Tick).runs).toBe(1);
  });
});

describe('@LeaderElection', () => {
  function leaderClass(events: string[], name: string) {
    @LeaderElection('leader-test', { ttl: 150 })
    class Leader {
      lock: LockContext | undefined;
      onLeadershipAcquired(lock: LockContext) {
        this.lock = lock;
        events.push(`${name}:acquired:${lock.fencingToken}`);
      }
      onLeadershipLost(reason: LeadershipLostReason) {
        events.push(`${name}:lost:${reason}`);
      }
    }

    return Leader;
  }

  test('one leader at a time; closing the leader hands over to the other instance', async () => {
    const store = memoryLockStore();
    const events: string[] = [];
    const LeaderA = leaderClass(events, 'a');
    const LeaderB = leaderClass(events, 'b');
    // b's view of the store counts its campaign's attempts.
    let bAttempts = 0;
    const bStore: LockStore = {
      acquire: (...args) => (bAttempts++, store.acquire(...args)),
      renew: (...args) => store.renew(...args),
      release: (...args) => store.release(...args),
    };
    const a = await boot({ store }, [LeaderA]);

    await waitFor(() => a.get(Locks).isLeader('leader-test'), 'a to lead');
    const b = await boot({ store: bStore }, [LeaderB]);

    // b has campaigned (and retried) while a leads, rather than a fixed wait for that.
    await waitFor(() => bAttempts >= 2, "b's campaign to retry");
    expect(events).toHaveLength(1);
    expect(events[0]).toStartWith('a:acquired:');
    expect(a.get(Locks).isLeader('leader-test')).toBe(true);
    expect(b.get(Locks).isLeader('leader-test')).toBe(false);

    await close(a);
    expect(events[1]).toBe('a:lost:shutdown');
    await waitFor(() => events.length >= 3, 'b to take over'); // b retries every ttl / 3
    expect(events[2]).toStartWith('b:acquired:');
    expect(Number(events[2]!.split(':')[2])).toBeGreaterThan(Number(events[0]!.split(':')[2]));
    expect(b.get(Locks).isLeader('leader-test')).toBe(true);
  });

  test('a leader that dies is replaced after its lease expires, and learns it lost', async () => {
    const shared = memoryLockStore();
    let dead = false;
    const hang = () => new Promise<never>(() => {});
    const aStore: LockStore = {
      acquire: (k, o, t) => (dead ? hang() : shared.acquire(k, o, t)),
      renew: (k, o, t) => (dead ? hang() : shared.renew(k, o, t)),
      release: (k, o) => (dead ? hang() : shared.release(k, o)),
    };
    const events: string[] = [];
    const a = await boot({ store: aStore, storeTimeout: 40 }, [leaderClass(events, 'a')]);

    await sleep(20);
    await boot({ store: shared }, [leaderClass(events, 'b')]);
    dead = true;
    await sleep(350);
    expect(events[0]).toStartWith('a:acquired:');
    expect(events).toContain('a:lost:lost');
    expect(events.some((e) => e.startsWith('b:acquired:'))).toBe(true);
    expect(a.get(Locks).isLeader('leader-test')).toBe(false);
    dead = false;
  });

  test('onLeadershipAcquired throwing steps down', async () => {
    const log = captureLogger();
    const lost: string[] = [];
    let attempts = 0;

    @LeaderElection('flaky-leader', { ttl: 90 })
    class Flaky {
      onLeadershipAcquired() {
        attempts++;

        if (attempts === 1) throw new Error('not ready');
      }
      onLeadershipLost(reason: LeadershipLostReason) {
        lost.push(reason);
      }
    }
    const app = await boot({ logger: log.logger }, [Flaky]);

    await sleep(100);
    expect(lost[0]).toBe('error');
    expect(log.error.join('\n')).toContain('Flaky.onLeadershipAcquired failed');
    expect(attempts).toBeGreaterThanOrEqual(2);
    expect(app.get(Locks).isLeader('flaky-leader')).toBe(true);
  });
});

describe('boot and validation', () => {
  test('production refuses the in-memory store unless allowInMemoryStorage', async () => {
    const previous = process.env.NODE_ENV;

    process.env.NODE_ENV = 'production';

    try {
      expect(() => LocksModule.forRoot()).toThrow(/in-memory lock store/);
      expect(() => LocksModule.forRoot({ store: memoryLockStore() })).toThrow(
        /allowInMemoryStorage/,
      );
      expect(() => LocksModule.forRoot({ allowInMemoryStorage: true })).not.toThrow();
      @Module({ imports: [LocksModule.forRootAsync({ useFactory: () => ({}) })] })
      class AsyncModule {}
      await expect(Bunavel.create(AsyncModule)).rejects.toThrow(/in-memory lock store/);
    } finally {
      process.env.NODE_ENV = previous;
    }
  });

  test('forRootAsync resolves options from injected providers', async () => {
    const store = memoryLockStore();

    class Settings {
      readonly store = store;
    }
    @Module({ providers: [Settings], exports: [Settings] })
    class SettingsModule {}
    @Module({
      imports: [
        LocksModule.forRootAsync({
          imports: [SettingsModule],
          inject: [Settings],
          useFactory: (s: Settings) => ({ store: s.store, ttl: '2s' }),
        }),
      ],
    })
    class M {}
    const app = await Bunavel.create(M);

    apps.push(app);
    expect(app.get(Locks).store).toBe(store);
    expect(app.get(Locks).ttl).toBe(2000);
  });

  test('invalid options throw', () => {
    expect(() => LocksModule.forRoot({ ttl: 0 })).toThrow(RangeError);
    expect(() => LocksModule.forRoot({ storeTimeout: '1x' as '1s' })).toThrow(RangeError);
    expect(() => LocksModule.forRoot({ store: {} as LockStore })).toThrow(TypeError);
    expect(() => OnOneInstance({ key: '' })).toThrow(TypeError);
    expect(() => LeaderElection('')).toThrow(TypeError);
  });

  test('decorator misuse throws at class definition', () => {
    expect(() => {
      class Static {
        @OnOneInstance()
        static async run() {}
      }

      return Static;
    }).toThrow(/static method run/);
    expect(() => {
      class Twice {
        @WithoutOverlapping()
        @WithoutOverlapping()
        async run() {}
      }

      return Twice;
    }).toThrow(/applied twice/);
    expect(() => {
      class Conflict {
        @OnOneInstance({ key: 'a' })
        @WithoutOverlapping({ key: 'b' })
        async run() {}
      }

      return Conflict;
    }).toThrow(/share one key/);
  });

  test('a request-scoped class with lock decorators fails boot', async () => {
    @Injectable({ scope: Scope.REQUEST })
    class Scoped {
      @WithoutOverlapping()
      async run() {}
    }
    @Module({ imports: [LocksModule.forRoot()], providers: [Scoped] })
    class M {}
    await expect(Bunavel.create(M)).rejects.toThrow(
      /Scoped.run is lock-decorated, but Scoped is request-scoped/,
    );
  });

  test('a store whose init() fails fails boot', async () => {
    const store: LockStore = {
      ...memoryLockStore(),
      acquire: () => Promise.resolve({ acquired: false }),
      renew: () => Promise.resolve(false),
      release: () => Promise.resolve(false),
      init: () => Promise.reject(new Error('permission denied for schema public')),
    };

    @Module({ imports: [LocksModule.forRoot({ store })] })
    class M {}
    await expect(Bunavel.create(M)).rejects.toThrow(
      /setting up the lock store failed: permission denied/,
    );
  });

  test('constructor-less useValue providers are skipped by discovery', async () => {
    const TOKEN = Symbol('bare');

    @Module({
      imports: [LocksModule.forRoot()],
      providers: [{ provide: TOKEN as unknown as Class, useValue: Object.create(null) }],
    })
    class M {}
    const app = await Bunavel.create(M);

    apps.push(app);
    await app.init();
  });

  test('Locks is injectable anywhere (global module)', async () => {
    class Consumer {
      readonly locks = inject(Locks);
    }
    @Module({ providers: [Consumer], exports: [Consumer] })
    class Feature {}
    @Module({ imports: [LocksModule.forRoot(), Feature] })
    class M {}
    const app = await Bunavel.create(M);

    apps.push(app);
    expect(app.get(Consumer).locks).toBe(app.get(Locks));
  });
});

describe('leader hooks and shutdown (review fixes)', () => {
  test('close() is prompt when onLeadershipAcquired loops until the signal aborts', async () => {
    const events: string[] = [];
    const store = new ControlledStore();

    @LeaderElection('looping-leader', { ttl: 300 })
    class Looping {
      async onLeadershipAcquired(lock: LockContext) {
        while (!lock.signal.aborted) await sleep(10);

        events.push(`hook returned (${(lock.signal.reason as LockLostError).detectedBy})`);
      }
      onLeadershipLost(reason: LeadershipLostReason) {
        events.push(`lost ${reason}`);
      }
    }
    const app = await boot({ store }, [Looping]);

    await sleep(50);
    expect(app.get(Locks).isLeader('looping-leader')).toBe(true);
    const started = performance.now();

    await close(app);
    expect(performance.now() - started).toBeLessThan(500);
    expect(events.toSorted()).toEqual(['hook returned (shutdown)', 'lost shutdown']);
    expect(store.releases).toEqual(['looping-leader']);
  });

  test('the signal aborts (shutdown) before onLeadershipLost, which runs before the release', async () => {
    const order: string[] = [];
    const inner = memoryLockStore();
    const store: LockStore = {
      acquire: (k, o, t) => inner.acquire(k, o, t),
      renew: (k, o, t) => inner.renew(k, o, t),
      release: (k, o) => {
        order.push('release');

        return inner.release(k, o);
      },
    };
    let signal: AbortSignal | undefined;
    let stillOurs: boolean | undefined;

    @LeaderElection('ordered-leader')
    class Ordered {
      onLeadershipAcquired(lock: LockContext) {
        signal = lock.signal;
      }
      async onLeadershipLost(reason: LeadershipLostReason) {
        order.push(`lost ${reason}, aborted=${signal!.aborted}`);
        // Still ours while the hook runs: no other instance leads yet.
        stillOurs = !(await inner.acquire('ordered-leader', 'other', 1000)).acquired;
      }
    }
    const app = await boot({ store }, [Ordered]);

    await sleep(30);
    await close(app);
    expect(order).toEqual(['lost shutdown, aborted=true', 'release']);
    expect(stillOurs).toBe(true);
    expect(signal!.reason).toMatchObject({ detectedBy: 'shutdown' });
  });

  test("a throwing onLeadershipAcquired: signal aborts ('error'), then onLeadershipLost('error'), then release", async () => {
    const order: string[] = [];
    const inner = memoryLockStore();
    const store: LockStore = {
      acquire: (k, o, t) => inner.acquire(k, o, t),
      renew: (k, o, t) => inner.renew(k, o, t),
      release: (k, o) => {
        order.push('release');

        return inner.release(k, o);
      },
    };
    let signal: AbortSignal | undefined;
    let attempts = 0;

    @LeaderElection('erroring-leader', { ttl: 3000 })
    class Erroring {
      async onLeadershipAcquired(lock: LockContext) {
        if (attempts++ > 0) return;

        signal = lock.signal;
        throw new Error('not ready');
      }
      onLeadershipLost(reason: LeadershipLostReason) {
        order.push(`lost ${reason}, aborted=${signal!.aborted}`);
      }
    }
    await boot({ store }, [Erroring]);
    await sleep(50);
    expect(order).toEqual(['lost error, aborted=true', 'release']);
    expect(signal!.reason).toMatchObject({ detectedBy: 'error' });
  });

  test("a long-running onLeadershipAcquired doesn't delay onLeadershipLost('lost')", async () => {
    const store = new ControlledStore();
    const events: string[] = [];
    const finishers: Array<() => void> = [];

    @LeaderElection('busy-leader', { ttl: 90 })
    class Busy {
      async onLeadershipAcquired() {
        events.push('acquired');
        store.refuseRenew = true;
        await new Promise<void>((r) => finishers.push(r)); // ignores its signal
      }
      onLeadershipLost(reason: LeadershipLostReason) {
        events.push(`lost ${reason}`);
      }
    }
    await boot({ store, shutdownTimeout: 50 }, [Busy]);
    await sleep(120);
    // The first term's hook never returned, yet its loss was reported (and a new term began).
    expect(events.slice(0, 2)).toEqual(['acquired', 'lost lost']);
    store.refuseRenew = false;

    for (const finish of finishers) finish();
  });

  test('hooks that never return are bounded by shutdownTimeout', async () => {
    const log = captureLogger();
    const store = new ControlledStore();

    @LeaderElection('stuck-leader')
    class Stuck {
      onLeadershipAcquired() {
        return new Promise(() => {});
      }
      onLeadershipLost() {
        return new Promise(() => {});
      }
    }
    const app = await boot({ store, shutdownTimeout: 60, logger: log.logger }, [Stuck]);

    await sleep(30);
    const started = performance.now();

    await close(app);
    expect(performance.now() - started).toBeLessThan(400);
    expect(store.releases).toEqual(['stuck-leader']);
    expect(log.warn.join('\n')).toContain("onLeadershipLost('shutdown') still running");
  });

  test('close() keeps the process alive until its locks are released', async () => {
    const child = Bun.spawn(['bun', `${import.meta.dir}/fixtures/locks-exit.ts`], {
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const exited = await Promise.race([child.exited, Bun.sleep(10_000).then(() => 'hung')]);

    if (exited === 'hung') child.kill();

    const out = await new Response(child.stdout).text();

    expect(exited).toBe(0);
    const log = JSON.parse(out.trim().split('\n').pop()!) as string[];

    expect(log).toEqual([
      'hook returned',
      'release exit-leader',
      'release exit-job:owner',
      'closed',
    ]);
  }, 20_000);
});

describe('the context slot (review fixes)', () => {
  test('without context: true, arguments pass through untouched', async () => {
    class Plain {
      calls: unknown[][] = [];
      @WithoutOverlapping({ key: 'plain-1' })
      async withDefault(batch = 100) {
        this.calls.push([batch]);
      }
      @WithoutOverlapping({ key: 'plain-2' })
      async optional(id?: string) {
        this.calls.push([id]);
      }
      @OnEvent('thing.happened')
      @WithoutOverlapping({ key: 'plain-3' })
      async onThing(payload: unknown) {
        this.calls.push([payload]);
      }
    }
    const app = await boot({}, [Plain], { events: true });
    const plain = app.get(Plain);

    await plain.withDefault();
    await plain.optional();
    await app.get(EventEmitter).emitAsync('thing.happened');
    expect(plain.calls).toEqual([[100], [undefined], [undefined]]);
  });

  test('a default value before the context is refused at call time, never corrupting an argument', async () => {
    class Shifted {
      @WithoutOverlapping({ context: true })
      async run(id: string, batch = 100, lock?: LockContext): Promise<string | undefined> {
        return `${id}:${batch}:${typeof lock}`;
      }
    }
    const app = await boot({}, [Shifted]);

    await expect(app.get(Shifted).run('x')).rejects.toThrow(
      /Shifted.run: its LockContext parameter \(argument 1\) received string/,
    );
  });

  test('a caller passing extra arguments into the slot (@OnEvent adds the event name) is refused', async () => {
    class Listener {
      // @ts-expect-error @OnEvent's types catch it too: its listener gets (payload, eventName)
      @OnEvent('locks.test.paid', { suppressErrors: false })
      @WithoutOverlapping({ context: true })
      async onPaid(payload: unknown, lock?: LockContext) {
        void payload;
        void lock;
      }
    }
    const app = await boot({}, [Listener], { events: true });

    await expect(app.get(EventEmitter).emitAsync('locks.test.paid', { id: 1 })).rejects.toThrow(
      /argument 2\) received string/,
    );
  });

  test('context: true on a method with no countable parameter fails at class definition', () => {
    expect(() => {
      class Defaulted {
        // @ts-expect-error the types refuse it too: the last parameter isn't `lock?: LockContext`
        @WithoutOverlapping({ context: true })
        async run(batch = 100) {
          void batch;
        }
      }

      return Defaulted;
    }).toThrow(/context: true needs `lock\?: LockContext` as the last parameter/);
  });
});

describe('store edge cases (review fixes)', () => {
  test('a deadline loss releases the lease, even when a slow renewal landed', async () => {
    const inner = memoryLockStore();
    let slow = false;
    const store: LockStore = {
      acquire: (k, o, t) => inner.acquire(k, o, t),
      release: (k, o) => inner.release(k, o),
      renew: async (k, o, t) => {
        const renewed = await inner.renew(k, o, t);

        if (slow) await sleep(200);

        return renewed;
      },
    };
    const app = await boot({ store, ttl: 120, storeTimeout: 1000 });
    const lock = (await app.get(Locks).acquire('slow-renew'))!;

    slow = true;
    await new Promise((r) => lock.signal.addEventListener('abort', r));
    expect(lock.signal.reason).toMatchObject({ detectedBy: 'deadline' });
    // Without the release, the store would keep the renewed lease for another ttl.
    await sleep(160);
    expect((await inner.acquire('slow-renew', 'next', 1000)).acquired).toBe(true);
  });

  test('a grant that arrives after its ttl is handed back, not returned', async () => {
    const store = new ControlledStore();

    store.acquireDelay = 60;
    const log = captureLogger();
    const app = await boot({ store, storeTimeout: 1000, logger: log.logger });

    expect(await app.get(Locks).acquire('late-grant', { ttl: 40 })).toBeNull();
    await sleep(10);
    expect(store.releases).toEqual(['late-grant']);
    expect(log.warn.join('\n')).toContain('took longer than its ttl');
  });

  test('a store init() that hangs fails boot after storeTimeout', async () => {
    const store: LockStore = {
      acquire: () => Promise.resolve({ acquired: false }),
      renew: () => Promise.resolve(false),
      release: () => Promise.resolve(false),
      init: () => new Promise(() => {}),
    };

    @Module({ imports: [LocksModule.forRoot({ store, storeTimeout: 50 })] })
    class M {}
    await expect(Bunavel.create(M)).rejects.toThrow(
      /setting up the lock store failed: .*did not answer within 50ms/,
    );
  });
});

describe('leader terms never overlap (review fixes, round 2)', () => {
  test("after 'lost', term 2 starts only once term 1's hook has returned; close waits for it", async () => {
    const inner = memoryLockStore();
    let refuse = false;
    const store: LockStore = {
      acquire: (k, o, t) => inner.acquire(k, o, t),
      release: (k, o) => inner.release(k, o),
      renew: async (k, o, t) => {
        if (!refuse) return inner.renew(k, o, t);

        refuse = false;
        await inner.release(k, o); // the lease is gone: the key is free at once

        return false;
      },
    };
    const events: string[] = [];
    let active = 0;
    let maxActive = 0;

    @LeaderElection('term-leader', { ttl: 90 })
    class Terms {
      async onLeadershipAcquired(lock: LockContext) {
        maxActive = Math.max(maxActive, ++active);
        events.push(`start ${lock.fencingToken}`);

        while (!lock.signal.aborted) await sleep(5);

        await sleep(150); // slow cleanup after the term ends
        events.push(`end ${lock.fencingToken}`);
        active--;
      }
      onLeadershipLost(reason: LeadershipLostReason) {
        events.push(`lost ${reason}`);
      }
    }
    const app = await boot({ store, shutdownTimeout: 2000 }, [Terms]);

    await sleep(40);
    refuse = true;
    await sleep(300);
    expect(maxActive).toBe(1);
    const [start1, lost, end1, start2] = events;

    expect(start1).toStartWith('start ');
    expect(lost).toBe('lost lost');
    expect(end1).toBe(`end ${start1!.slice(6)}`);
    expect(start2).toStartWith('start ');
    expect(Number(start2!.slice(6))).toBeGreaterThan(Number(start1!.slice(6)));

    // Lose term 2 and close at once: close() waits for the ended term's hook too.
    refuse = true;
    await sleep(40);
    await close(app);
    expect(active).toBe(0);
    expect(events.at(-1)).toStartWith('end ');
  });
});

describe('forwarded contexts (review fixes, round 2)', () => {
  test("a LockContext forwarded from another key is replaced by the method's own", async () => {
    class Chain {
      seen: string[] = [];
      @WithoutOverlapping({ key: 'outer', context: true })
      async outer(lock?: LockContext): Promise<void> {
        await this.inner('x', lock);
      }
      @WithoutOverlapping({ key: 'inner', context: true })
      async inner(id: string, lock?: LockContext): Promise<void> {
        this.seen.push(`${id}:${lock!.key}`);
      }
    }
    const app = await boot({}, [Chain]);

    await app.get(Chain).outer();
    expect(app.get(Chain).seen).toEqual(['x:inner']);
  });
});

describe('a hook that never returns (review fixes, round 3)', () => {
  test('a campaign blocked on a previous hook for more than ttl warns once, naming the class and key', async () => {
    const store = new ControlledStore();
    const log = captureLogger();
    const finishers: Array<() => void> = [];
    let terms = 0;

    @LeaderElection('stuck-term', { ttl: 60 })
    class StuckTerm {
      async onLeadershipAcquired() {
        terms++;
        store.refuseRenew = true;
        await new Promise<void>((r) => finishers.push(r)); // ignores lock.signal
      }
    }
    await boot({ store, logger: log.logger, shutdownTimeout: 50 }, [StuckTerm]);
    await sleep(250);
    const warnings = log.warn.filter((m) => m.includes('from a previous term'));

    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('StuckTerm');
    expect(warnings[0]).toContain('"stuck-term"');
    expect(terms).toBe(1); // still out of the election
    // Once the hook returns, the instance campaigns again.
    store.refuseRenew = false;

    for (const finish of finishers) finish();

    await sleep(60);
    expect(terms).toBe(2);

    for (const finish of finishers) finish();
  });
});
