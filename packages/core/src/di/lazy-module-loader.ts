import { AsyncLocalStorage } from 'node:async_hooks';
import type { Class } from '../core.types';
import type {
  LazyModuleHost,
  LazyModuleSource,
  LoadJob,
  LoadQueue,
} from '../interfaces/lazy-module.interface';
import type { DynamicModule } from '../interfaces/module-options.interface';
import { lazyEntry } from '../utils/lazy-entry';
import { LoadPromise } from './lazy-load-promise';
import {
  buildLoad,
  cycle,
  nameOf,
  shuttingDown,
  undoLoad,
  use,
  waitsOf,
  type ModuleUsers,
} from './lazy-load-run';
import type { ModuleRef } from './module-ref';

/** The load whose work is running here (its scan, builds and hooks). */
const loading = new AsyncLocalStorage<LoadJob>();

/** How long app shutdown waits for loads still running before tearing down. */
export const LAZY_LOAD_SHUTDOWN_WAIT_MS = 10_000;
/** How long a load may wait in a queue behind a running one before a warning is logged. */
export const LAZY_LOAD_STALL_WARN_MS = 10_000;

type Settle = { resolve: (ref: ModuleRef) => void; reject: (error: unknown) => void };

const newQueue = (): LoadQueue => ({ pending: [], current: undefined });

/** The load running in this async context, unless it has ended. */
const currentLoad = (): LoadJob | undefined => {
  const job = loading.getStore();

  return job && !job.finished ? job : undefined;
};

/**
 * Loads a module the app didn't import at boot, on first use, and returns its ModuleRef:
 *
 *   const reports = await inject(LazyModuleLoader).load(() =>
 *     import('./reports/reports.module').then((m) => m.ReportsModule),
 *   );
 *
 * Its providers (and those of modules it imports that the app hasn't loaded yet) are built,
 * then get onModuleInit and onApplicationBootstrap; modules already loaded are reused. A
 * module loads once. Its instances shut down with the app. Controllers are refused (routes
 * are compiled into Bun.serve at listen), and explorers don't look again.
 *
 * Why loads can't deadlock. Loads run in queues: top-level ones in one, and those a load's
 * hooks start in that load's own queue (moved to the top-level queue once it ends). The
 * loader keeps a wait-for graph of every wait between loads: a queued load waits for the
 * loads ahead of it and the one running in its queue; a load whose hook awaits another
 * waits for it (seen through LoadPromise, so a load fired and forgotten adds nothing). The
 * graph stays acyclic: a newly queued load has no load waiting for it, so its queue edges
 * can't close a cycle; a load starting or ending only removes edges; and before a wait edge
 * is added, a path back from the awaited load is looked for. On such a path, every queued
 * load is started at once (leaving its queue, so its edges go), which breaks the path; a
 * path of running loads only is a real cycle, and that await rejects naming it. A deadlock
 * among loads needs a cycle, so there is none.
 */
export class LazyModuleLoader {
  private readonly jobs = new Map<Class | DynamicModule, LoadJob>();
  private readonly settles = new WeakMap<LoadJob, Settle>();
  private readonly users: ModuleUsers = new Map();
  /** Loads started outside any load, run one at a time. */
  private readonly root = newQueue();
  private readonly running = new Set<LoadJob>();
  private closing = false;

  /** @internal Injected (`inject(LazyModuleLoader)`), not built by hand. */
  constructor(private readonly host: LazyModuleHost) {
    host.loadSink = () => {
      const job = currentLoad();

      // What its own new modules build, plus every transient built here (one per injection,
      // made for the load); a singleton a hook makes in an app module stays the app's.
      return (
        job &&
        ((instance, by, transient) =>
          void ((transient || job.created.includes(by)) && job.tracked.push(instance)))
      );
    };
  }

  /**
   * The ModuleRef of a module, loaded now if it isn't yet. A module the app imported at boot
   * comes back as it is. The cache is keyed by the module class, or by the DynamicModule
   * object: `load(() => Mod.forRoot())` builds a new module on every call, so keep the
   * object (`const reports = Mod.forRoot()`) and load that. A load that fails leaves nothing
   * of its own behind (what it built is shut down and dropped) and a later load tries again.
   */
  load(source: LazyModuleSource): Promise<ModuleRef> {
    const requester = currentLoad();
    let job: LoadJob | undefined;
    const waiters = new Set<LoadJob>();
    let fail!: (error: unknown) => void;
    const out = new LoadPromise((resolve, reject) => {
      fail = reject;
      this.request(source, requester).then((j) => {
        job = j;

        for (const w of waiters) this.wait(w, j, reject);

        Promise.prototype.then.call(j.promise, resolve, reject);
      }, reject);
    });

    out.onWait = () => {
      const waiter = currentLoad();

      if (!waiter) return;

      if (job) this.wait(waiter, job, fail);
      else waiters.add(waiter);
    };

    return out;
  }

  /**
   * Shutdown: no new loads; queued ones are refused; running ones are waited for (at most
   * LAZY_LOAD_SHUTDOWN_WAIT_MS), so what they build is torn down with the app.
   */
  async beforeShutdown(): Promise<void> {
    this.closing = true;

    for (const job of this.jobs.values()) if (job.state === 'queued') this.refuseQueued(job);

    if (this.running.size === 0) return;

    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, LAZY_LOAD_SHUTDOWN_WAIT_MS);
    });
    const settled = Promise.allSettled([...this.running].map((j) => j.promise));

    await Promise.race([settled, timeout]).finally(() => clearTimeout(timer));
  }

  /** The job for `source`: the cached one, or a new one queued. */
  private async request(
    source: LazyModuleSource,
    requester: LoadJob | undefined,
  ): Promise<LoadJob> {
    const entry = await lazyEntry(source);
    const existing = this.jobs.get(entry);

    if (existing && existing.state !== 'failed') return existing;

    if (
      this.closing ||
      this.host.hookStarted('beforeShutdown') ||
      this.host.hookStarted('onModuleDestroy')
    )
      throw shuttingDown(entry);

    const job = this.createJob(entry);

    this.jobs.set(entry, job);
    const queue = requester && !requester.finished ? requester.children : this.root;

    job.queue = queue;
    queue.pending.push(job);
    this.pump(queue);
    this.watch(job);

    return job;
  }

  /** @internal ms a load may wait behind a running one before a warning (tests lower it). */
  stallWarnMs = LAZY_LOAD_STALL_WARN_MS;

  /**
   * A wait the loader can't see (a hook awaiting a promise of its own that awaits the load)
   * can still deadlock: a load queued that long behind a running one is reported, once.
   */
  private watch(job: LoadJob): void {
    if (job.state !== 'queued' || !job.queue?.current || job.stall) return;

    job.stall = setTimeout(() => {
      const ahead = job.queue?.current;

      if (job.state !== 'queued' || !ahead) return;

      this.host.warn(
        `LazyModuleLoader: load(${job.name}) has waited ${this.stallWarnMs}ms behind load(${ahead.name}), which is still running. ` +
          `If a hook of ${ahead.name} waits for ${job.name} through a promise of its own (a memoized async function), ` +
          "the loader can't see that wait and both stay stuck: keep and await the promise load() returns instead",
      );
    }, this.stallWarnMs);
    job.stall.unref?.();
  }

  /** `waiter` waits for `job`: queued loads on a path back are started; a real cycle fails. */
  private wait(waiter: LoadJob, job: LoadJob, fail: (error: unknown) => void): void {
    if (job.state === 'done' || job.state === 'failed') return;

    for (;;) {
      const path = this.pathTo(job, waiter, new Set());

      if (!path) break;

      const queued = path.filter((j) => j.state === 'queued');

      if (queued.length === 0) return fail(cycle(job, [waiter, ...path]));

      for (const q of queued) this.startNow(q);
    }

    waiter.awaiting.add(job);
    const done = () => void waiter.awaiting.delete(job);

    Promise.prototype.then.call(job.promise, done, done);
  }

  /** A path of waits from `from` to `to`, if there is one. */
  private pathTo(from: LoadJob, to: LoadJob, seen: Set<LoadJob>): LoadJob[] | undefined {
    if (from === to) return [to];

    if (seen.has(from)) return undefined;

    seen.add(from);

    for (const next of waitsOf(from)) {
      const rest = this.pathTo(next, to, seen);

      if (rest) return [from, ...rest];
    }

    return undefined;
  }

  private createJob(entry: Class | DynamicModule): LoadJob {
    let settle!: Settle;
    const promise = new Promise<ModuleRef>((resolve, reject) => {
      settle = { resolve, reject };
    });

    // Callers get their own LoadPromise: this one mustn't report an unhandled rejection.
    promise.catch(() => {});
    const job: LoadJob = {
      entry,
      name: nameOf(entry),
      promise,
      state: 'queued',
      queue: undefined,
      children: newQueue(),
      awaiting: new Set(),
      created: [],
      tracked: [],
      ref: undefined,
      finished: false,
      stall: undefined,
    };

    this.settles.set(job, settle);

    return job;
  }

  private pump(queue: LoadQueue): void {
    if (queue.current) return;

    const job = queue.pending.shift();

    if (!job) return;

    job.queue = undefined;
    queue.current = job;
    void this.start(job).finally(() => {
      queue.current = undefined;
      this.pump(queue);
    });
  }

  /** A queued load something waits for that would never start: started now, out of its queue. */
  private startNow(job: LoadJob): void {
    const queue = job.queue!;

    queue.pending.splice(queue.pending.indexOf(job), 1);
    job.queue = undefined;
    void this.start(job);
  }

  private async start(job: LoadJob): Promise<void> {
    const settle = this.settles.get(job)!;

    clearTimeout(job.stall);

    if (this.closing) return this.refuseQueued(job);

    job.state = 'running';
    this.running.add(job);

    try {
      const ref = await loading.run(job, async () => {
        // Looked up when it runs: a module an earlier load built is handed out whole, and
        // this load counts as using it (a failed load around it won't drop it).
        const known = this.host.moduleFor(job.entry);

        if (known) use(this.users, job, known);

        return known ?? (await buildLoad(this.host, job, this.users));
      });

      job.state = 'done';
      job.ref = ref;
      settle.resolve(ref);
    } catch (error) {
      job.state = 'failed';
      const dropped = await loading.run(job, () => undoLoad(this.host, job, this.users));

      if (this.jobs.get(job.entry) === job) this.jobs.delete(job.entry);

      // Loads done earlier whose module it dropped (one it created) are forgotten too.
      for (const [entry, other] of this.jobs)
        if (other.ref && dropped.has(other.ref)) this.jobs.delete(entry);

      settle.reject(error);
    } finally {
      job.finished = true;
      this.running.delete(job);
      // Loads its hooks started and left queued go on as top-level loads.
      const left = job.children.pending.splice(0);

      for (const child of left) child.queue = this.root;

      for (const child of left) this.watch(child);

      this.root.pending.push(...left);
      this.pump(this.root);
    }
  }

  private refuseQueued(job: LoadJob): void {
    const queue = job.queue;

    if (queue) queue.pending.splice(queue.pending.indexOf(job), 1);

    job.queue = undefined;
    job.state = 'failed';
    job.finished = true;

    if (this.jobs.get(job.entry) === job) this.jobs.delete(job.entry);

    clearTimeout(job.stall);
    this.settles.get(job)!.reject(shuttingDown(job.entry));
  }
}
