import { hostname } from 'node:os';
import { InjectionToken, ModuleRef, inject, type Token } from '@bunavel/core';
import {
  bindings,
  getLeader,
  getLockedMethods,
  type DecoratedRunner,
  type LeaderHooks,
  type LeadershipLostReason,
  type MethodPlan,
} from './decorators';
import { longTimeout, sleep, toMs, type Duration } from './duration';
import {
  LockNotAcquiredError,
  LockStoreTimeoutError,
  LocksError,
  type LockLostError,
} from './errors';
import { Lock, type LockContext, type LockHost, type LocksLogger } from './lock';
import {
  MemoryLockStore,
  isLockStore,
  isLockStoreFactory,
  type LockStore,
  type LockStoreFactory,
} from './store';

/** Options after validation, as the Locks service reads them: `inject(LOCKS_OPTIONS)`. */
export interface ResolvedLocksOptions {
  /** Undefined: a new in-memory store per app. */
  readonly store: LockStore | LockStoreFactory | undefined;
  readonly ttl: number;
  readonly storeTimeout: number;
  readonly shutdownTimeout: number;
  readonly handoverGrace: number;
  readonly logger: LocksLogger;
}

export const LOCKS_OPTIONS = new InjectionToken<ResolvedLocksOptions>('LOCKS_OPTIONS');

export interface AcquireOptions {
  /** Lease length. Default: LocksModule's `ttl`. Renewed every `ttl / 3` while held. */
  ttl?: Duration;
  /** Keep retrying (with backoff) this long while the key is taken. Default 0: one try. */
  wait?: Duration;
  /** Stop waiting, including during a store call; acquire() rejects with its reason. */
  signal?: AbortSignal;
}

type Lease = { lock: Lock; lastStart: number };

const consoleLogger: LocksLogger = {
  debug: (m) => console.debug(`[bunavel:locks] ${m}`),
  warn: (m, e) =>
    e === undefined
      ? console.warn(`[bunavel:locks] ${m}`)
      : console.warn(`[bunavel:locks] ${m}`, e),
  error: (m, e) => console.error(`[bunavel:locks] ${m}`, e),
};

/** @internal */
export const defaultLogger = consoleLogger;

function checkKey(key: unknown): asserts key is string {
  if (typeof key !== 'string' || key === '')
    throw new TypeError(`Locks: key must be a non-empty string, got ${String(key)}`);
}

/**
 * Distributed locks (Nest's `Locks`): `inject(Locks)`.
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
    const name = `${instance.constructor.name}.${String(plan.method)}`;
    if (this.stopping) {
      this.logger.debug(`${name} skipped: the application is shutting down`);
      return Promise.resolve(undefined);
    }
    const key = plan.key ?? name;
    const run = (async () => {
      let context: LockContext | undefined;
      if (plan.oneInstance) {
        const lease = await this.ownership(
          `${key}:owner`,
          plan.oneInstance.ttl ?? this.options.ttl,
        );
        if (!lease) {
          this.logger.debug(`${name} skipped: another instance owns "${key}"`);
          return undefined;
        }
        lease.lastStart = performance.now();
        context = lease.lock.context;
      }
      let runLock: Lock | null = null;
      if (plan.withoutOverlapping) {
        runLock = await this.tryAcquire(key, plan.withoutOverlapping.ttl ?? this.options.ttl);
        if (!runLock) {
          this.logger.debug(`${name} skipped: "${key}" is already running`);
          return undefined;
        }
        context = runLock.context;
      }
      try {
        const callArgs = plan.context ? withContext(args, context!, plan.length, name) : args;
        return await original.apply(instance, callArgs);
      } finally {
        if (runLock)
          await runLock.release().catch((error: unknown) => {
            this.logger.warn(`releasing "${key}" after ${name} failed`, error);
          });
      }
    })();
    this.running.add(run);
    const forget = () => this.running.delete(run);
    run.then(forget, forget);
    return run;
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
    const ms = this.options.storeTimeout;
    return new Promise<T>((resolve, reject) => {
      let settled = false;
      const onAbort = () => {
        if (settled) return;
        finish();
        reject(signal!.reason);
      };
      // During shutdown the timer holds the process open, so close() can finish its releases.
      const cancel = longTimeout(
        () => {
          if (settled) return;
          finish();
          reject(new LockStoreTimeoutError(key, method, ms));
        },
        ms,
        this.stopping,
      );
      const finish = () => {
        settled = true;
        cancel();
        signal?.removeEventListener('abort', onAbort);
      };
      if (signal?.aborted) return onAbort();
      signal?.addEventListener('abort', onAbort, { once: true });
      let promise: Promise<T>;
      try {
        promise = Promise.resolve(run());
      } catch (error) {
        promise = Promise.reject(error);
      }
      promise.then(
        (value) => {
          if (settled) return onLate?.(value);
          finish();
          resolve(value);
        },
        (error: unknown) => {
          if (settled) return;
          finish();
          reject(error);
        },
      );
    });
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
    if (this.running.size > 0) {
      let cancel: (() => void) | undefined;
      const timedOut = new Promise<'timeout'>((resolve) => {
        cancel = longTimeout(() => resolve('timeout'), this.options.shutdownTimeout, true);
      });
      const result = await Promise.race([
        Promise.allSettled(this.running).then(() => 'done' as const),
        timedOut,
      ]);
      cancel?.();
      if (result === 'timeout')
        this.logger.warn(
          `shutdown: ${this.running.size} lock-decorated call(s) still running after ${this.options.shutdownTimeout}ms; releasing their locks`,
        );
    }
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
    const modules = this.moduleRef.container.modules;
    // Decorated methods and leaders need one long-lived instance: fail boot rather than
    // leave them unbound.
    for (const mod of modules) {
      for (const { cls, reason } of mod.nonSingletons()) {
        const method = getLockedMethods(cls)[0];
        const leader = getLeader(cls);
        if (method || leader) {
          const what = method
            ? `${cls.name}.${String(method.key)} is lock-decorated`
            : `${cls.name} has @LeaderElection`;
          throw new Error(
            `${what}, but ${cls.name} is ${reason}. Locks need a singleton: move it to a class without request-scoped dependencies`,
          );
        }
      }
    }
    for (const mod of modules) {
      for (const instance of mod.instances()) {
        if (typeof instance !== 'object' || instance === null || this.seen.has(instance)) continue;
        this.seen.add(instance);
        const ctor: unknown = instance.constructor;
        // A useValue object may have no constructor (Object.create(null)).
        if (typeof ctor !== 'function') continue;
        const leader = getLeader(ctor);
        if (getLockedMethods(ctor).length === 0 && !leader) continue;
        const bound = bindings.get(instance);
        if (bound && bound !== this)
          throw new Error(
            `${ctor.name}: this object is already a provider of another app's LocksModule; give each app its own instance`,
          );
        bindings.set(instance, this);
        if (leader) {
          this.elections.push(
            new Election(
              (key, ttl) => this.tryAcquire(key, ttl),
              instance as LeaderHooks,
              ctor.name,
              leader.key,
              leader.ttl ?? this.options.ttl,
              this.options.shutdownTimeout,
              this.logger,
            ),
          );
        }
      }
    }
  }
}

const issued = new WeakSet<object>();

/**
 * Fill the method's `lock?: LockContext` slot (its last declared parameter, index
 * `length - 1`) when the caller left it out or passed undefined. Only for methods whose
 * decorator says `context: true`; the decorator's types make that slot an optional
 * LockContext. A slot holding anything else is refused rather than overwritten or
 * misread: it means a default parameter value before the context shifted `length`, or a
 * caller (such as an event emitter) passing more arguments than declared.
 */
function withContext(
  args: unknown[],
  context: LockContext,
  length: number,
  name: string,
): unknown[] {
  const i = length - 1;
  issued.add(context);
  const current = args[i];
  // A LockContext this package issued, forwarded by the caller (e.g. one decorated method
  // passing its own `lock` on): replace it with this method's, whose key and fencing token
  // are the ones this run holds. Keeping the caller's would fence writes with another key's
  // token.
  const forwarded = typeof current === 'object' && current !== null && issued.has(current);
  if (args.length <= i || current === undefined || forwarded) {
    const out = args.slice();
    out.length = Math.max(out.length, i + 1);
    out[i] = context;
    return out;
  }
  throw new LocksError(
    `${name}: its LockContext parameter (argument ${i + 1}) received ${typeof current}. ` +
      "Declare the context as the method's last parameter, with no default values before it, " +
      "and don't pass that argument",
  );
}

function createStore(option: LockStore | LockStoreFactory | undefined): LockStore {
  if (option === undefined) return new MemoryLockStore();
  if (isLockStoreFactory(option)) {
    const store = option.create(<T>(token: Token<T>) => inject(token, { optional: true }));
    if (!isLockStore(store))
      throw new Error(`LocksModule: the ${option.kind} store factory did not return a LockStore`);
    return store;
  }
  return option;
}

/** Wait for `promise` up to `ms` (ref'd: used during shutdown). True if it settled. */
async function settleWithin(promise: Promise<unknown>, ms: number): Promise<boolean> {
  let cancel: (() => void) | undefined;
  const timedOut = new Promise<false>((resolve) => {
    cancel = longTimeout(() => resolve(false), ms, true);
  });
  const settled = promise.then(
    () => true,
    () => true,
  );
  const result = await Promise.race([settled, timedOut]);
  cancel?.();
  return result;
}

/**
 * One @LeaderElection provider's campaign. Campaign steps run one at a time, in order.
 * onLeadershipAcquired runs on its own (it may loop until `lock.signal` aborts), so a lost
 * lease is reported and shutdown proceeds while it is still running. A new term waits for
 * the previous term's hook to return, so two terms' hooks never overlap; not leading
 * meanwhile is the safe state.
 */
class Election {
  private lock: Lock | undefined;
  /** onLeadershipAcquired calls that haven't returned yet (the current or an ended term). */
  private readonly hooks = new Set<Promise<unknown>>();
  private cancelRetry: (() => void) | undefined;
  private stopped = false;
  private started = false;
  private chain: Promise<void> = Promise.resolve();

  constructor(
    private readonly acquire: (key: string, ttl: number) => Promise<Lock | null>,
    private readonly instance: LeaderHooks,
    private readonly name: string,
    readonly key: string,
    private readonly ttl: number,
    private readonly shutdownTimeout: number,
    private readonly logger: LocksLogger,
  ) {}

  get leading(): boolean {
    return this.lock?.held === true;
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    this.campaign();
  }

  private enqueue(step: () => Promise<void>): Promise<void> {
    return (this.chain = this.chain.then(step).catch((error: unknown) => {
      this.logger.error(`${this.name}: leader election step failed`, error);
    }));
  }

  private retry(): void {
    if (this.stopped) return;
    this.cancelRetry?.();
    this.cancelRetry = longTimeout(() => this.campaign(), this.ttl / 3);
  }

  private campaign(): void {
    void this.enqueue(async () => {
      if (this.stopped || this.lock) return;
      if (this.hooks.size > 0) {
        // The previous term ended ('lost' or 'error') but its hook still runs: wait. A hook
        // that never returns keeps this instance out of the election (safe, but say so once).
        const warn = longTimeout(() => {
          this.logger.warn(
            `${this.name}: onLeadershipAcquired from a previous term of "${this.key}" is still running ` +
              `${this.ttl}ms after its term ended; this instance won't campaign again until it returns ` +
              '(return once lock.signal aborts)',
          );
        }, this.ttl);
        await Promise.allSettled(this.hooks);
        warn();
        if (this.stopped || this.lock) return;
      }
      let lock: Lock | null;
      try {
        lock = await this.acquire(this.key, this.ttl);
      } catch (error) {
        this.logger.warn(`${this.name}: leader election for "${this.key}" failed; retrying`, error);
        return this.retry();
      }
      if (!lock) return this.retry();
      if (this.stopped) {
        await lock.release().catch(() => {});
        return;
      }
      this.lock = lock;
      lock.signal.addEventListener('abort', () => this.onLost(lock), { once: true });
      const hook = (async () => this.instance.onLeadershipAcquired?.(lock.context))();
      this.hooks.add(hook);
      hook.then(
        () => this.hooks.delete(hook),
        (error: unknown) => {
          this.hooks.delete(hook);
          this.onHookFailed(lock, error);
        },
      );
    });
  }

  /** onLeadershipAcquired threw: abort the term's signal, report 'error', then release. */
  private onHookFailed(lock: Lock, error: unknown): void {
    this.logger.error(`${this.name}.onLeadershipAcquired failed; stepping down`, error);
    void this.enqueue(async () => {
      if (this.lock !== lock) return;
      this.lock = undefined;
      lock.abortSignal('error');
      await this.lost('error');
      await lock.release().catch(() => {});
      this.retry();
    });
  }

  /**
   * The lease was lost. Reported at once, even if onLeadershipAcquired is still running:
   * another instance may already lead, so the hook (watching `lock.signal`) must stop.
   */
  private onLost(lock: Lock): void {
    void this.enqueue(async () => {
      if (this.lock !== lock) return;
      this.lock = undefined;
      await this.lost('lost');
      this.retry();
    });
  }

  private async lost(reason: LeadershipLostReason): Promise<void> {
    try {
      await this.instance.onLeadershipLost?.(reason);
    } catch (error) {
      this.logger.error(`${this.name}.onLeadershipLost failed`, error);
    }
  }

  /**
   * Hand over: abort the term's signal (a hook looping on it returns), call
   * onLeadershipLost('shutdown'), wait for every hook still running (this term's and any
   * from an ended term), then release. Each wait is bounded by `shutdownTimeout`, so a hook
   * that never returns can't hang app.close().
   */
  async stop(): Promise<void> {
    this.stopped = true;
    this.cancelRetry?.();
    const lock = this.lock;
    if (lock) {
      this.lock = undefined;
      lock.abortSignal('shutdown');
      if (!(await settleWithin(this.lost('shutdown'), this.shutdownTimeout)))
        this.logger.warn(
          `${this.name}.onLeadershipLost('shutdown') still running after ${this.shutdownTimeout}ms`,
        );
      await this.waitForHooks();
      await lock.release().catch((error: unknown) => {
        this.logger.warn(`${this.name}: releasing leadership "${this.key}" failed`, error);
      });
    }
    // A hook from an ended term may still run even when this instance no longer leads.
    else await this.waitForHooks();
    // A campaign step still in flight releases what it gets (it sees `stopped`).
    await settleWithin(this.chain, this.shutdownTimeout);
  }

  private async waitForHooks(): Promise<void> {
    if (this.hooks.size === 0) return;
    if (!(await settleWithin(Promise.allSettled(this.hooks), this.shutdownTimeout)))
      this.logger.warn(
        `${this.name}.onLeadershipAcquired still running after ${this.shutdownTimeout}ms; releasing leadership anyway`,
      );
  }
}
