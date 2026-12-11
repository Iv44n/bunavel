import { hostname } from 'node:os';
import { ModuleRef, inject } from '@bunavel/core';
import { runDecoratedMethod, type DecoratedRunHost, type Lease } from './decorated-run';
import type { Election } from './election';
import { LockNotAcquiredError, LocksError, type LockLostError } from './errors';
import type { AcquireOptions } from './interfaces/acquire-options.interface';
import type { LockStore } from './interfaces/lock-store.interface';
import type { DecoratedRunner, MethodPlan } from './interfaces/method-plan.interface';
import { Lock, type LockHost } from './lock';
import { LOCKS_OPTIONS } from './locks.constants';
import { exploreLocks } from './locks.explorer';
import { waitForRunning } from './shutdown';
import { callStore } from './store-call';
import { createStore } from './stores/create-store';
import { checkKey } from './utils/check-key';
import { sleep } from './utils/sleep';
import { toMs } from './utils/to-ms';

/**
 * Distributed locks: `inject(Locks)`.
 *
 *   const lock = await locks.acquire('invoices:export', { wait: '5s' });
 *   if (lock) try { await exportInvoices(lock.fencingToken, lock.signal) } finally { await lock.release() }
 *
 *   await locks.withLock('invoices:export', (lock) => exportInvoices(lock.fencingToken));
 *
 * It also runs the methods marked `@OnOneInstance()` / `@WithoutOverlapping()` and the
 * `@LeaderElection()` providers of its app.
 */
export class Locks implements DecoratedRunner {
  private readonly options = inject(LOCKS_OPTIONS);
  private readonly moduleRef = inject(ModuleRef);
  /** The store every instance shares. */
  readonly store: LockStore = createStore(this.options.store);
  /** Prefix of every owner id this process writes (host, pid, random). */
  readonly instanceId = `${hostname()}:${process.pid}:${Bun.randomUUIDv7().slice(-12)}`;
  private readonly logger = this.options.logger;
  private seq = 0;
  private readonly held = new Set<Lock>();
  private readonly leases = new Map<string, Lease>();
  private readonly pendingLeases = new Map<string, Promise<Lease | undefined>>();
  private readonly running = new Set<Promise<unknown>>();
  private readonly elections: Election[] = [];
  private readonly seen = new WeakSet<object>();
  /** Set at onModuleDestroy: decorated calls skip, elections stop. */
  private stopping = false;
  /** Aborted when this service shuts down: waits stop, acquire() rejects. */
  private readonly closed = new AbortController();
  private readonly host: LockHost = {
    store: this.store,
    logger: this.logger,
    call: (method, key, run) => this.call(method, key, run),
    forget: (lock, lost) => this.forget(lock, lost),
  };
  private readonly runHost: DecoratedRunHost = {
    logger: this.logger,
    ttl: this.options.ttl,
    running: this.running,
    isStopping: () => this.stopping,
    ownership: (key, ttl) => this.ownership(key, ttl),
    tryAcquire: (key, ttl) => this.tryAcquire(key, ttl),
  };

  /** Default lease length in ms. */
  get ttl(): number {
    return this.options.ttl;
  }

  /** Locks this process holds right now (from acquire(), decorators and elections). */
  get heldKeys(): string[] {
    return [...this.held].map((l) => l.key);
  }

  /** True while this process leads the election `key` (see @LeaderElection). */
  isLeader(key: string): boolean {
    return this.elections.some((e) => e.key === key && e.leading);
  }

  /**
   * Take `key`. Resolves the held Lock, or null if the key stayed taken for `wait`. Rejects
   * with LockStoreTimeoutError if the store doesn't answer within `storeTimeout` (a lock
   * the store grants after that is released), or with the signal's reason if it aborts.
   */
  async acquire(key: string, options: AcquireOptions = {}): Promise<Lock | null> {
    checkKey(key);
    const ttl = options.ttl === undefined ? this.options.ttl : toMs(options.ttl, 'acquire() ttl');
    const wait = options.wait === undefined ? 0 : toMs(options.wait, 'acquire() wait', true);

    options.signal?.throwIfAborted();
    this.throwIfClosed();
    const signal = options.signal
      ? AbortSignal.any([options.signal, this.closed.signal])
      : this.closed.signal;
    const until = performance.now() + wait;
    let backoff = 25;

    for (;;) {
      const lock = await this.tryAcquire(key, ttl, signal);

      if (lock) return lock;

      const left = until - performance.now();

      if (left <= 0) return null;

      await sleep(Math.min(backoff * (0.5 + Math.random()), left), signal);
      backoff = Math.min(backoff * 2, 1000);
    }
  }

  /**
   * Run `fn` holding `key`, then release it. Rejects with LockNotAcquiredError if the key
   * stayed taken for `wait`. `fn` gets the lock: pass `lock.fencingToken` to your writes and
   * stop when `lock.signal` aborts.
   */
  async withLock<T>(
    key: string,
    fn: (lock: Lock) => T | PromiseLike<T>,
    options: AcquireOptions = {},
  ): Promise<T> {
    const lock = await this.acquire(key, options);

    if (!lock)
      throw new LockNotAcquiredError(
        key,
        options.wait === undefined ? 0 : toMs(options.wait, 'withLock() wait', true),
      );

    try {
      return await fn(lock);
    } finally {
      await lock.release().catch((error: unknown) => {
        this.logger.warn(`releasing "${key}" failed (it expires after its ttl)`, error);
      });
    }
  }

  // ---- decorated methods ----

  /** @internal Called by the wrapper of a @OnOneInstance/@WithoutOverlapping method. */
  runDecorated(
    instance: object,
    plan: MethodPlan,
    original: (...args: unknown[]) => unknown,
    args: unknown[],
  ): Promise<unknown> {
    return runDecoratedMethod(this.runHost, instance, plan, original, args);
  }

  /** The held ownership lease `key`, taking it if free. One store call at a time per key. */
  private ownership(key: string, ttl: number): Promise<Lease | undefined> {
    const lease = this.leases.get(key);

    if (lease?.lock.held) return Promise.resolve(lease);

    let pending = this.pendingLeases.get(key);

    if (!pending) {
      pending = this.tryAcquire(key, ttl)
        .then((lock) => {
          if (!lock) return undefined;

          const taken: Lease = { lock, lastStart: 0 };

          this.leases.set(key, taken);
          lock.signal.addEventListener(
            'abort',
            () => {
              if (this.leases.get(key) === taken) this.leases.delete(key);
            },
            { once: true },
          );

          return taken;
        })
        .finally(() => this.pendingLeases.delete(key));
      this.pendingLeases.set(key, pending);
    }

    return pending;
  }

  // ---- store calls ----

  /** One acquire attempt. Null if taken, or if this service closed meanwhile. */
  private async tryAcquire(key: string, ttl: number, signal?: AbortSignal): Promise<Lock | null> {
    const owner = `${this.instanceId}:${++this.seq}`;
    const sentAt = performance.now();
    const result = await this.call(
      'acquire',
      key,
      () => this.store.acquire(key, owner, ttl),
      signal,
      (late) => {
        // Granted after we gave up: hand it straight back.
        if (late.acquired) void this.store.release(key, owner).catch(() => {});
      },
    );

    if (!result.acquired) return null;

    if (!Number.isSafeInteger(result.fencingToken) || result.fencingToken < 1) {
      void this.store.release(key, owner).catch(() => {});
      throw new LocksError(
        `Lock store returned fencing token ${String(result.fencingToken)} for "${key}"; expected a positive safe integer`,
      );
    }

    // The lease started no later than sentAt; if ttl has already passed (a very slow store),
    // it may be someone else's by now: give it back rather than hand out an expired lock.
    if (performance.now() - sentAt >= ttl) {
      void this.store.release(key, owner).catch(() => {});
      this.logger.warn(`acquiring "${key}" took longer than its ttl (${ttl}ms); released it`);

      return null;
    }

    const lock = new Lock(this.host, key, owner, result.fencingToken, ttl, sentAt);

    if (this.closed.signal.aborted) {
      await lock.release().catch(() => {});

      return null;
    }

    this.held.add(lock);

    return lock;
  }

  /** Run a store call bounded by `storeTimeout` (and `signal`). */
  private call<T>(
    method: 'acquire' | 'renew' | 'release' | 'init',
    key: string,
    run: () => Promise<T>,
    signal?: AbortSignal,
    onLate?: (value: T) => void,
  ): Promise<T> {
    return callStore(this.options.storeTimeout, this.stopping, method, key, run, signal, onLate);
  }

  private forget(lock: Lock, lost?: LockLostError): void {
    this.held.delete(lock);

    if (lost && lost.detectedBy !== 'shutdown') this.logger.warn(lost.message);
  }

  private throwIfClosed(): void {
    if (this.closed.signal.aborted) throw new LocksError('Locks: the application has shut down');
  }

  // ---- lifecycle ----

  async onModuleInit(): Promise<void> {
    if (this.store.init) {
      try {
        const init = this.store.init.bind(this.store);

        await this.call('init', '(store)', () => init());
      } catch (error) {
        throw new LocksError(
          `LocksModule: setting up the lock store failed: ${(error as Error)?.message}`,
          {
            cause: error,
          },
        );
      }
    }

    this.explore();
  }

  onApplicationBootstrap(): void {
    // Route enhancers are built by app.init(), after onModuleInit.
    this.explore();

    for (const election of this.elections) election.start();
  }

  /** Decorated calls start skipping, and leaders hand over (onLeadershipLost('shutdown')). */
  async onModuleDestroy(): Promise<void> {
    this.stopping = true;
    await Promise.all(this.elections.map((e) => e.stop()));
  }

  /**
   * Wait (up to `shutdownTimeout`) for decorated calls still running, then release every
   * lock this process holds. Runs before connections close (onApplicationShutdown).
   */
  async beforeApplicationShutdown(): Promise<void> {
    this.stopping = true;

    if (this.running.size > 0)
      await waitForRunning(this.running, this.options.shutdownTimeout, this.logger);

    this.closed.abort(new LocksError('Locks: the application is shutting down'));
    // An ownership lease whose call started moments ago is kept for the rest of
    // `handoverGrace`, so instances whose scheduler fires the same tick a bit later skip it
    // instead of running it a second time.
    const graces = [...this.leases.values()].map(
      (l) => l.lastStart + this.options.handoverGrace - performance.now(),
    );
    const grace = Math.max(0, ...graces);

    if (grace > 0) await sleep(grace, undefined, true);

    await Promise.all([...this.held].map((lock) => lock.releaseForShutdown()));
    this.leases.clear();
  }

  // ---- discovery ----

  private explore(): void {
    exploreLocks(
      {
        runner: this,
        seen: this.seen,
        elections: this.elections,
        ttl: this.options.ttl,
        shutdownTimeout: this.options.shutdownTimeout,
        logger: this.logger,
        tryAcquire: (key, ttl) => this.tryAcquire(key, ttl),
      },
      this.moduleRef.container.modules,
    );
  }
}
