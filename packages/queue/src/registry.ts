import {
  DelayedError,
  FlowProducer,
  Queue,
  QueueEvents,
  UnrecoverableError,
  Worker,
  type BackendFactory,
  type DefaultJobOptions,
  type IQueueBackend,
  type Job,
  type JobSchedulerJson,
  type QueueOptions,
} from 'bullmq';
import { inject, ModuleRef, RequestScope, type StandardSchemaV1 } from '@bunavel/core';
import type { Container } from '@bunavel/core/internal';
import {
  DEFAULT_CLIENTS,
  openConnection,
  type QueueClient,
  type QueueComponent,
  type QueueConnectionOptions,
} from './connection';
import type { JobSchemas } from './definition';
import {
  getEventsListener,
  getProcessMethods,
  getProcessor,
  getQueueEvents,
  getScheduled,
  getWorkerEvents,
  type ProcessorDef,
  type ScheduledDef,
} from './decorators';

export interface QueueLogger {
  warn(message: string): void;
  error(message: string, error: unknown): void;
}

const consoleLogger: QueueLogger = {
  warn: (m) => console.warn(`[bunavel:queue] ${m}`),
  error: (m, e) => console.error(`[bunavel:queue] ${m}`, e),
};

/** A `QueueModule.forRoot()` config after defaults. */
export interface ResolvedQueueConfig {
  readonly key: string;
  readonly prefix: string;
  readonly defaultJobOptions: DefaultJobOptions | undefined;
  /** Redis connection options, or the custom backend's connection as given. */
  readonly connection: unknown;
  readonly client: QueueClient | undefined;
  readonly backendFactory: BackendFactory<IQueueBackend, unknown> | undefined;
  readonly verifyConnection: boolean;
  readonly healthTimeout: number;
  readonly shutdownTimeout: number;
  readonly manualRegistration: boolean;
  readonly logger: QueueLogger | undefined;
  readonly scheduler: {
    readonly queue: string;
    readonly concurrency: number;
    readonly prune: boolean;
  };
  readonly unknownJobs: { readonly maxWait: number; readonly delay: number };
}

export interface RegisterQueueOptions extends Omit<
  QueueOptions,
  'connection' | 'prefix' | 'defaultJobOptions'
> {
  name: string;
  /** Job name → Standard Schema; usually from `defineQueue()`. Workers validate against it. */
  jobs?: JobSchemas;
  /** `QueueModule.forRoot({ configKey })` config to use. Default: the default config. */
  configKey?: string;
  /** Overrides the config's prefix for this queue (its workers and listeners follow). */
  prefix?: string;
  /** Merged over the config's `defaultJobOptions`. */
  defaultJobOptions?: DefaultJobOptions;
  /**
   * Driver for this queue's connection and its worker's. Default: the config's, else Bun's
   * for the queue and ioredis for the worker (see `DEFAULT_CLIENTS`).
   */
  client?: QueueClient;
}

interface QueueEntry {
  readonly name: string;
  readonly queue: Queue;
  readonly config: ResolvedQueueConfig;
  readonly prefix: string;
  readonly client: QueueClient | undefined;
  readonly jobs: JobSchemas | undefined;
  readonly close: () => void;
}

interface Closable {
  close(force?: boolean): Promise<void>;
}

interface Running<T extends Closable> {
  readonly component: T;
  readonly disconnect: () => void;
}

interface RunningWorker extends Running<Worker> {
  readonly config: ResolvedQueueConfig;
  /** Handler calls in progress (validation included), so shutdown knows what is active. */
  readonly inflight: Set<Promise<unknown>>;
}

/** How to get the object a job runs on: one long-lived instance, or a new one per job. */
interface Target {
  readonly cls: Function;
  readonly mod: ModuleRef;
  readonly instance: object | undefined;
}

type Args = [job: Job, token?: string, signal?: AbortSignal];

/** Everything QueueModule created for one app. Shared by every QueueRegistry instance of it. */
class QueueState {
  readonly queues = new Map<string, QueueEntry>();
  readonly flows = new Map<string, Running<FlowProducer>>();
  readonly workers = new Map<string, RunningWorker>();
  readonly listeners: Array<Running<QueueEvents>> = [];
  readonly configs = new Map<string, ResolvedQueueConfig>();
  /** Job scheduler ids each config's @Scheduled methods declare, set by register(). */
  readonly scheduled = new Map<string, ReadonlySet<string>>();
  registering: Promise<void> | undefined = undefined;
  draining: Promise<void> | undefined = undefined;
  closing: Promise<void> | undefined = undefined;
}

const states = new WeakMap<Container, QueueState>();

/**
 * Owns every Queue, Worker, QueueEvents and FlowProducer QueueModule creates, and their
 * connections. `register()` (Nest's `BullRegistrar.register()`) starts processors,
 * listeners and schedulers; it runs at bootstrap unless `manualRegistration` is set.
 */
export class QueueRegistry {
  private readonly moduleRef = inject(ModuleRef);
  private readonly state: QueueState;

  constructor() {
    const container = this.moduleRef.container;
    let state = states.get(container);
    if (!state) states.set(container, (state = new QueueState()));
    this.state = state;
  }

  /** Every queue QueueModule created, including the internal `@Scheduled` queues. */
  queues(): Queue[] {
    return [...this.state.queues.values()].map((e) => e.queue);
  }

  getQueue(name: string): Queue | undefined {
    return this.state.queues.get(name)?.queue;
  }

  /** The worker of the `@Processor` (or `@Scheduled` queue) for a queue, once registered. */
  getWorker(name: string): Worker | undefined {
    return this.state.workers.get(name)?.component;
  }

  workers(): Worker[] {
    return [...this.state.workers.values()].map((w) => w.component);
  }

  getFlowProducer(name: string): FlowProducer | undefined {
    return this.state.flows.get(name)?.component;
  }

  /** Whether register() has run (and succeeded). */
  get registered(): boolean {
    return this.state.registering !== undefined;
  }

  /**
   * Discover `@Processor`, `@QueueEventsListener` and `@Scheduled` classes and start them.
   * Everything is validated before anything starts. Idempotent; a failed call is rolled back,
   * so it can be retried.
   */
  register(): Promise<void> {
    const state = this.state;
    if (state.closing || state.draining) return Promise.reject(new Error('QueueModule: closed'));
    return (state.registering ??= this.discoverAndStart().catch(async (error: unknown) => {
      state.registering = undefined;
      throw error;
    }));
  }

  /**
   * Remove job schedulers on a config's scheduler queue that no `@Scheduled` method of this
   * app declares (renamed or deleted methods). Call it once every instance runs the new
   * code, e.g. after a deploy: an instance still on older code would lose its schedulers
   * (it re-adds them on its next boot). `forRoot({ scheduler: { prune: true } })` runs it at
   * every boot instead, for apps that never overlap versions. Resolves to the removed ids.
   */
  async pruneSchedulers(configKey?: string): Promise<string[]> {
    if (!this.registered)
      throw new Error('QueueRegistry.pruneSchedulers(): call it after register()');
    return this.prune(this.config(configKey, 'QueueRegistry.pruneSchedulers()'));
  }

  private async prune(config: ResolvedQueueConfig): Promise<string[]> {
    const declared = this.state.scheduled.get(config.key) ?? new Set<string>();
    const name = config.scheduler.queue;
    const entry = this.state.queues.get(name);
    // Registered with registerQueue() (allowed while the config has no @Scheduled methods):
    // its job schedulers are the app's own.
    if (entry && !this.state.scheduled.has(config.key))
      throw new Error(
        `QueueRegistry.pruneSchedulers(): "${name}" is a registered queue, not the @Scheduled queue of config "${config.key}"`,
      );
    // No @Scheduled method left in this config: a short-lived queue does the cleanup.
    const queue = entry?.queue ?? (await this.createQueue({ name }, config));
    try {
      const removed: string[] = [];
      for (const s of await queue.getJobSchedulers(0, -1)) {
        if (s.key && !declared.has(s.key)) {
          await queue.removeJobScheduler(s.key);
          removed.push(s.key);
          this.logger(config).warn(
            `removed job scheduler "${s.key}" from "${name}": no @Scheduled method declares it`,
          );
        }
      }
      return removed;
    } finally {
      if (!entry) await this.dropQueue(name);
    }
  }

  async onApplicationBootstrap(): Promise<void> {
    for (const config of this.configs()) if (config.manualRegistration) return;
    await this.register();
  }

  /** Workers finish their active jobs (up to `shutdownTimeout`), while connections are open. */
  beforeApplicationShutdown(): Promise<void> {
    return (this.state.draining ??= this.drain());
  }

  /** Queues, flow producers and every connection. */
  onApplicationShutdown(): Promise<void> {
    return (this.state.closing ??= this.closeAll());
  }

  // ---- creation (called by QueueModule's providers) ----

  /** @internal */
  addConfig(config: ResolvedQueueConfig): ResolvedQueueConfig {
    const existing = this.state.configs.get(config.key);
    if (existing && existing !== config)
      throw new Error(
        `QueueModule.forRoot(): config "${config.key}" is registered twice. Give one a configKey.`,
      );
    this.state.configs.set(config.key, config);
    return config;
  }

  /** @internal */
  async createQueue(options: RegisterQueueOptions, config: ResolvedQueueConfig): Promise<Queue> {
    const {
      name,
      jobs,
      configKey: _configKey,
      prefix = config.prefix,
      defaultJobOptions,
      client,
      ...queueOptions
    } = options;
    const existing = this.state.queues.get(name);
    if (existing) {
      // Registered by several modules (as Nest users do): one Queue, if the registrations agree.
      if (existing.config !== config || existing.prefix !== prefix)
        throw new Error(
          `QueueModule.registerQueue(): queue "${name}" is registered twice with different configs or prefixes`,
        );
      if (jobs && existing.jobs && jobs !== existing.jobs)
        throw new Error(
          `QueueModule.registerQueue(): queue "${name}" is registered twice with different job schemas. ` +
            'Declare them once with defineQueue() and register that.',
        );
      if (jobs && !existing.jobs)
        this.state.queues.set(name, { ...existing, jobs: Object.freeze({ ...jobs }) });
      return existing.queue;
    }
    const opened = this.connect(config, 'queue', client);
    const opts: QueueOptions = {
      ...queueOptions,
      prefix,
      connection: opened.connection as QueueOptions['connection'],
      defaultJobOptions:
        config.defaultJobOptions || defaultJobOptions
          ? { ...config.defaultJobOptions, ...defaultJobOptions }
          : undefined,
    };
    const queue = construct(
      config,
      () => new Queue(name, opts),
      (factory) => new Queue(name, opts, factory),
    );
    queue.on('error', (error) => this.logger(config).error(`queue "${name}" error`, error));
    const entry: QueueEntry = {
      name,
      queue,
      config,
      prefix,
      client,
      jobs: jobs ? Object.freeze({ ...jobs }) : undefined,
      close: opened.close,
    };
    // Recorded before the check, so a failed check still closes it on shutdown.
    this.state.queues.set(name, entry);
    if (config.verifyConnection) {
      try {
        await withTimeout(queue.waitUntilReady(), config.healthTimeout);
      } catch (error) {
        await this.dropQueue(name);
        throw new Error(
          `QueueModule: could not connect queue "${name}"${config.key === 'default' ? '' : ` (config "${config.key}")`}: ${(error as Error).message}`,
          { cause: error },
        );
      }
    }
    return queue;
  }

  /** @internal */
  createFlowProducer(
    name: string,
    config: ResolvedQueueConfig,
    options: { prefix?: string; client?: QueueClient },
  ): FlowProducer {
    if (this.state.flows.has(name))
      throw new Error(`QueueModule.registerFlowProducer(): "${name}" is registered twice`);
    const opened = this.connect(config, 'flow', options.client);
    const opts = {
      prefix: options.prefix ?? config.prefix,
      connection: opened.connection as QueueOptions['connection'],
    };
    const producer = construct(
      config,
      () => new FlowProducer(opts),
      (factory) => new FlowProducer(opts, factory),
    );
    producer.on('error', (error) =>
      this.logger(config).error(`flow producer "${name}" error`, error),
    );
    this.state.flows.set(name, { component: producer, disconnect: opened.close });
    return producer;
  }

  /** Close a queue QueueModule made and forget it. */
  private async dropQueue(name: string): Promise<void> {
    const entry = this.state.queues.get(name);
    if (!entry) return;
    this.state.queues.delete(name);
    await within(entry.queue.close(), CLOSE_GRACE);
    entry.close();
  }

  // ---- discovery ----

  private configs(): ResolvedQueueConfig[] {
    return [...this.state.configs.values()];
  }

  private config(key: string | undefined, where: string): ResolvedQueueConfig {
    const config = this.state.configs.get(key ?? 'default');
    if (!config)
      throw new Error(
        `${where}: no QueueModule config ${key ? `"${key}"` : '(default)'}. ` +
          `Register it with QueueModule.forRoot(${key ? `{ configKey: '${key}' }` : ''}).`,
      );
    return config;
  }

  private logger(config?: ResolvedQueueConfig): QueueLogger {
    return config?.logger ?? this.state.configs.get('default')?.logger ?? consoleLogger;
  }

  private connect(config: ResolvedQueueConfig, component: QueueComponent, client?: QueueClient) {
    if (config.backendFactory) return { connection: config.connection, close: () => {} };
    return openConnection(
      client ?? config.client ?? DEFAULT_CLIENTS[component],
      config.connection as QueueConnectionOptions,
      component,
    );
  }

  private async discoverAndStart(): Promise<void> {
    const processors: Array<Target & { def: ProcessorDef }> = [];
    const listeners: Array<Target & { instance: object }> = [];
    const scheduled: Array<Target & { def: ScheduledDef }> = [];
    // One entry per class: a provider listed in two modules is two instances of one class,
    // and would otherwise open two listeners or declare its schedulers twice.
    const seenClasses = new Set<Function>();
    const seen = new Set<object>();

    for (const mod of this.moduleRef.container.modules) {
      for (const { cls, reason } of mod.nonSingletons()) {
        if (seenClasses.has(cls)) continue;
        seenClasses.add(cls);
        const listener = getEventsListener(cls);
        if (listener)
          throw new Error(
            `@QueueEventsListener('${listener.queue}') on ${cls.name}, but ${cls.name} is ${reason}. ` +
              'Queue event listeners need a singleton: move the listener to a class without request-scoped dependencies',
          );
        const def = getProcessor(cls);
        if (def) {
          const event = getWorkerEvents(cls)[0];
          if (event)
            throw new Error(
              `@OnWorkerEvent('${event.event}') on ${cls.name}.${String(event.key)}, but ${cls.name} is ${reason}, ` +
                'so it has no long-lived instance to receive worker events. Move the listener to a singleton ' +
                '(e.g. a @QueueEventsListener class)',
            );
          processors.push({ cls, mod, instance: undefined, def });
        }
        for (const s of getScheduled(cls))
          scheduled.push({ cls, mod, instance: undefined, def: s });
      }
      for (const instance of mod.instances()) {
        if (typeof instance !== 'object' || instance === null || seen.has(instance)) continue;
        seen.add(instance);
        const ctor: unknown = instance.constructor;
        // A useValue object may have no constructor (Object.create(null)).
        if (typeof ctor !== 'function' || seenClasses.has(ctor)) continue;
        const def = getProcessor(ctor);
        const listener = getEventsListener(ctor);
        const schedules = getScheduled(ctor);
        if (!def && !listener && schedules.length === 0) continue;
        seenClasses.add(ctor);
        if (def) processors.push({ cls: ctor, mod, instance, def });
        if (listener) listeners.push({ cls: ctor, mod, instance });
        for (const s of schedules) scheduled.push({ cls: ctor, mod, instance, def: s });
      }
    }

    // Plan everything first, so a mistake fails boot before any worker starts.
    const workerPlans = processors.map((p) => this.planProcessor(p, processors));
    const listenerPlans = listeners.map((l) => this.planListener(l));
    const schedulePlans = this.planSchedules(scheduled);

    const queuesBefore = new Set(this.state.queues.keys());
    try {
      for (const plan of workerPlans) plan();
      for (const plan of listenerPlans) await plan();
      for (const plan of schedulePlans) await plan();
      for (const config of this.configs()) if (config.scheduler.prune) await this.prune(config);
    } catch (error) {
      // Nothing runs before register() succeeds, so undo everything it made, including the
      // scheduler queues: a retried register() starts clean.
      const made: Array<Running<Closable>> = [
        ...this.state.workers.values(),
        ...this.state.listeners,
      ];
      this.state.workers.clear();
      this.state.listeners.length = 0;
      this.state.scheduled.clear();
      for (const r of made) {
        await within(r.component.close(true), CLOSE_GRACE);
        r.disconnect();
      }
      for (const name of this.state.queues.keys())
        if (!queuesBefore.has(name)) await this.dropQueue(name);
      throw error;
    }
    for (const { component } of this.state.workers.values()) {
      component.run().catch((error: unknown) => {
        this.logger().error(`worker for "${component.name}" stopped`, error);
      });
    }
  }

  /** Validates a @Processor class and returns a function that creates its (stopped) worker. */
  private planProcessor(
    p: Target & { def: ProcessorDef },
    all: Array<Target & { def: ProcessorDef }>,
  ): () => RunningWorker {
    const { cls, def } = p;
    const where = `@Processor('${def.queue}') on ${cls.name}`;
    const entry = this.state.queues.get(def.queue);
    if (!entry)
      throw new Error(
        `${where}: no queue named "${def.queue}" is registered. Add QueueModule.registerQueue({ name: '${def.queue}' }).`,
      );
    const other = all.find((o) => o !== p && o.def.queue === def.queue);
    if (other)
      throw new Error(
        `${where}: ${other.cls.name} already processes "${def.queue}". One @Processor per queue: ` +
          'its worker takes every job name, so a second one would fail jobs it has no handler for',
      );
    const handlers = new Map<string, string | symbol>();
    for (const m of getProcessMethods(cls)) {
      if (handlers.has(m.name) && handlers.get(m.name) !== m.key)
        throw new Error(`${where}: two @Process('${m.name}') methods`);
      handlers.set(m.name, m.key);
    }
    const proto = (cls as { prototype: Record<string | symbol, unknown> }).prototype;
    const fallback = typeof proto.process === 'function';
    if (handlers.size === 0 && !fallback)
      throw new Error(`${where}: add a process(job) method or @Process(name) methods`);
    if (entry.jobs) {
      for (const name of handlers.keys()) {
        if (!Object.hasOwn(entry.jobs, name))
          throw new Error(
            `${where}: @Process('${name}') is not a job of queue "${def.queue}" (its jobs: ${Object.keys(entry.jobs).join(', ')})`,
          );
      }
    }
    const config = entry.config;
    const handled = [...handlers.keys()];
    const inflight = new Set<Promise<unknown>>();
    const handle = async (...args: Args): Promise<unknown> => {
      const [job, token] = args;
      const jobs = this.state.queues.get(def.queue)?.jobs;
      // An unknown name may come from a newer producer during a deploy: put it back for a
      // worker that knows it. Invalid data for a known name fails for good.
      if (jobs && !Object.hasOwn(jobs, job.name))
        return this.deferUnknown(
          job,
          token,
          entry.queue,
          config,
          `Job "${job.name}" (id ${job.id}) is not a job of queue "${def.queue}" (its jobs: ${Object.keys(jobs).join(', ')})`,
        );
      const key = handlers.get(job.name) ?? (fallback ? 'process' : undefined);
      if (key === undefined)
        return this.deferUnknown(
          job,
          token,
          entry.queue,
          config,
          `No handler for job "${job.name}" (id ${job.id}) on queue "${def.queue}": ` +
            `${cls.name} handles ${handled.join(', ')} and has no process(job) method`,
        );
      await endPutBack(job);
      if (jobs) await validate(job, def.queue, jobs);
      return invoke(p, key, args);
    };
    const run = track(inflight, handle);

    return () => {
      const { client, ...workerOptions } = def.options;
      const opened = this.connect(config, 'worker', client ?? entry.client);
      const opts = {
        ...workerOptions,
        prefix: entry.prefix,
        connection: opened.connection as QueueOptions['connection'],
        autorun: false,
      };
      const worker = construct(
        config,
        () => new Worker(def.queue, run, opts),
        (factory) => new Worker(def.queue, run, opts, factory),
      );
      const events = getWorkerEvents(cls);
      if (!events.some((e) => e.event === 'error'))
        worker.on('error', (error) =>
          this.logger(config).error(`worker for "${def.queue}" error`, error),
        );
      if (p.instance) {
        for (const e of events) {
          const fn = (p.instance as Record<string | symbol, unknown>)[e.key];
          if (typeof fn !== 'function') continue;
          worker.on(e.event, (...a: unknown[]) =>
            this.safely(config, `${cls.name}.${String(e.key)}`, () =>
              Reflect.apply(fn, p.instance, a),
            ),
          );
        }
      }
      const running = { component: worker, disconnect: opened.close, config, inflight };
      this.state.workers.set(def.queue, running);
      return running;
    };
  }

  /**
   * A job this process can't run (unknown name, or a scheduler tick for a method it lacks)
   * goes back to the queue, delayed, so a worker that can run it takes it: during a deploy
   * old and new instances share queues. Put-backs don't count as attempts. The window runs
   * from the first put-back, recorded in the job's log, for `unknownJobs.maxWait`; delays
   * double from `unknownJobs.delay` up to 30 s. Then the job fails with `reason`. The log
   * records that the window closed when the job fails or reaches a handler, so a later
   * put-back (after `job.retry()`, or a retryable failure) starts a new one. On a backend
   * that can't store job logs, the bound is a put-back count instead (`deferByCount`).
   */
  private async deferUnknown(
    job: Job,
    token: string | undefined,
    queue: Queue,
    config: ResolvedQueueConfig,
    reason: string,
  ): Promise<never> {
    const { maxWait, delay } = config.unknownJobs;
    if (token === undefined || maxWait <= 0) throw new UnrecoverableError(reason);
    const now = Date.now();
    let start = await putBackSince(queue, job);
    if (start === null) return this.deferByCount(job, token, config, reason);
    if (start === undefined) {
      // No window open: start one now, and check the backend keeps the marker.
      const marked = await job.log(`${PUT_BACK_MARK}${now}: ${reason}`).then(
        () => true,
        () => false,
      );
      if (!marked || (await putBackSince(queue, job)) == null)
        return this.deferByCount(job, token, config, reason);
      start = now;
      this.logger(config).warn(
        `${reason}; putting it back for another worker (for up to ${formatMs(maxWait)})`,
      );
    }
    const waited = now - start;
    if (waited >= maxWait) {
      await job.log(PUT_BACK_END).catch(() => {});
      this.logger(config).warn(`${reason}; no worker ran it in ${formatMs(waited)}, failing it`);
      throw new UnrecoverableError(
        `${reason} (put back for ${formatMs(waited)}; no worker ran it)`,
      );
    }
    // Doubles: each wait is about the time waited so far. Never past the window's end.
    const wait = Math.max(
      1,
      Math.min(Math.max(delay, waited), MAX_DEFER_MS, start + maxWait - now),
    );
    await job.moveToDelayed(now + wait, token);
    throw new DelayedError();
  }

  /**
   * deferUnknown() on a backend that can't store job logs: no window start to read back, so
   * the bound is a put-back count from the attempt counters (each start that didn't end in a
   * failed attempt was a put-back or a stall), up to the put-backs the delay schedule fits
   * in `maxWait`.
   */
  private async deferByCount(
    job: Job,
    token: string,
    config: ResolvedQueueConfig,
    reason: string,
  ): Promise<never> {
    const { maxWait, delay } = config.unknownJobs;
    const putBacks = Math.max(0, job.attemptsStarted - job.attemptsMade - 1);
    const schedule = putBackSchedule(maxWait, delay, putBacks + 1);
    if (putBacks >= schedule.length) {
      this.logger(config).warn(`${reason}; no worker ran it, failing it`);
      throw new UnrecoverableError(`${reason} (put back ${putBacks} times; no worker ran it)`);
    }
    if (putBacks === 0)
      this.logger(config).warn(
        `${reason}; putting it back for another worker (for up to ${formatMs(maxWait)})`,
      );
    await job.moveToDelayed(Date.now() + schedule[putBacks]!, token);
    throw new DelayedError();
  }

  private planListener(l: Target & { instance: object }): () => Promise<Running<QueueEvents>> {
    const def = getEventsListener(l.cls)!;
    const where = `@QueueEventsListener('${def.queue}') on ${l.cls.name}`;
    const entry = this.state.queues.get(def.queue);
    const { client, configKey, prefix, ...options } = def.options;
    const config = entry ? entry.config : this.config(configKey, where);
    return async () => {
      const opened = this.connect(config, 'events', client);
      const opts = {
        ...options,
        prefix: prefix ?? entry?.prefix ?? config.prefix,
        connection: opened.connection as QueueOptions['connection'],
        autorun: false,
      };
      const events = construct(
        config,
        () => new QueueEvents(def.queue, opts),
        (factory) => new QueueEvents(def.queue, opts, factory),
      );
      const handlers = getQueueEvents(l.cls);
      if (!handlers.some((h) => h.event === 'error'))
        events.on('error', (error) =>
          this.logger(config).error(`queue events for "${def.queue}" error`, error),
        );
      for (const h of handlers) {
        const fn = (l.instance as Record<string | symbol, unknown>)[h.key];
        if (typeof fn !== 'function') continue;
        events.on(h.event, (...a: unknown[]) =>
          this.safely(config, `${l.cls.name}.${String(h.key)}`, () =>
            Reflect.apply(fn, l.instance, a),
          ),
        );
      }
      const running = { component: events, disconnect: opened.close };
      this.state.listeners.push(running);
      events.run().catch((error: unknown) => {
        this.logger(config).error(`queue events for "${def.queue}" stopped`, error);
      });
      await events.waitUntilReady();
      return running;
    };
  }

  /**
   * Groups @Scheduled methods by config. Each config with any gets an internal queue (the
   * config's `scheduler.queue`), one job scheduler per method, and a worker that runs them.
   */
  private planSchedules(
    scheduled: Array<Target & { def: ScheduledDef }>,
  ): Array<() => Promise<void>> {
    const byConfig = new Map<ResolvedQueueConfig, Map<string, Target & { def: ScheduledDef }>>();
    for (const s of scheduled) {
      const id = s.def.options.name ?? `${s.cls.name}.${String(s.def.key)}`;
      const where = `@Scheduled on ${s.cls.name}.${String(s.def.key)}`;
      const config = this.config(s.def.options.configKey, where);
      let map = byConfig.get(config);
      if (!map) byConfig.set(config, (map = new Map()));
      const dup = map.get(id);
      if (dup)
        throw new Error(
          `${where}: job scheduler "${id}" is also declared on ${dup.cls.name}.${String(dup.def.key)}. Give one a { name }.`,
        );
      map.set(id, s);
    }
    const plans: Array<() => Promise<void>> = [];
    for (const config of this.configs()) {
      const targets = byConfig.get(config) ?? new Map<string, Target & { def: ScheduledDef }>();
      const queueName = config.scheduler.queue;
      if (this.state.queues.has(queueName) && targets.size > 0)
        throw new Error(
          `@Scheduled: queue "${queueName}" (config "${config.key}") is reserved for scheduled methods, ` +
            'but it is also registered with registerQueue(). Rename one: forRoot({ scheduler: { queue } }).',
        );
      // No queue (and no connection) for a config without @Scheduled methods.
      if (targets.size === 0) continue;
      plans.push(async () => {
        const queue = await this.createQueue({ name: queueName }, config);
        for (const [id, { def }] of targets) {
          const repeat = {
            ...def.schedule,
            ...(def.options.tz !== undefined ? { tz: def.options.tz } : {}),
            ...(def.options.limit !== undefined ? { limit: def.options.limit } : {}),
          };
          const template = { name: id, data: def.options.data, opts: def.options.jobOptions };
          // Unchanged since the last boot (of any instance): leave it, so a restart doesn't
          // reset `limit`'s count or fire `immediately` again.
          if (sameScheduler(await queue.getJobScheduler(id), repeat, template)) continue;
          await queue.upsertJobScheduler(
            id,
            def.options.immediately !== undefined
              ? { ...repeat, immediately: def.options.immediately }
              : repeat,
            template,
          );
        }
        this.state.scheduled.set(config.key, new Set(targets.keys()));
        const inflight = new Set<Promise<unknown>>();
        const run = track(inflight, async (...args: Args): Promise<unknown> => {
          const [job, token] = args;
          const target = targets.get(job.name);
          // Another app version (or app) declares it: let an instance that has it run it.
          if (!target)
            return this.deferUnknown(
              job,
              token,
              queue,
              config,
              `No @Scheduled method for job scheduler "${job.name}" (id ${job.id}) on "${queueName}" in this process`,
            );
          await endPutBack(job);
          return invoke(target, target.def.key, args);
        });
        const opened = this.connect(config, 'worker');
        const opts = {
          prefix: config.prefix,
          connection: opened.connection as QueueOptions['connection'],
          concurrency: config.scheduler.concurrency,
          autorun: false,
        };
        const worker = construct(
          config,
          () => new Worker(queueName, run, opts),
          (factory) => new Worker(queueName, run, opts, factory),
        );
        worker.on('error', (error) =>
          this.logger(config).error(`worker for "${queueName}" error`, error),
        );
        worker.on('failed', (job, error) =>
          this.logger(config).error(`scheduled job "${job?.name}" failed`, error),
        );
        this.state.workers.set(queueName, {
          component: worker,
          disconnect: opened.close,
          config,
          inflight,
        });
      });
    }
    return plans;
  }

  private safely(config: ResolvedQueueConfig, where: string, fn: () => unknown): void {
    try {
      const out = fn();
      if (out instanceof Promise)
        out.catch((error: unknown) => this.logger(config).error(`${where} failed`, error));
    } catch (error) {
      this.logger(config).error(`${where} failed`, error);
    }
  }

  // ---- shutdown ----

  private async drain(): Promise<void> {
    const state = this.state;
    await state.registering?.catch(() => {});
    await Promise.all([...state.workers.values()].map((w) => this.closeWorker(w)));
    await Promise.all(
      state.listeners.map(async ({ component, disconnect }) => {
        await within(component.close(), CLOSE_GRACE);
        disconnect();
      }),
    );
  }

  /**
   * Stop taking jobs and let the jobs in progress finish (up to `shutdownTimeout`), then
   * close. BullMQ's graceful close waits for every job it fetched, including one whose
   * handler hasn't started yet, and never reopens a connection. If nothing is running and
   * it still hasn't finished after a short grace period, Redis is unreachable, so the
   * connections are dropped instead of waiting out `shutdownTimeout`.
   */
  private async closeWorker({ component: worker, disconnect, config, inflight }: RunningWorker) {
    const timeout = config.shutdownTimeout;
    const deadline = Date.now() + timeout;
    let closed = false;
    const closing = worker.close().then(
      () => void (closed = true),
      (error: unknown) => {
        closed = true;
        this.logger(config).error(`closing worker for "${worker.name}" failed`, error);
      },
    );
    let idleSince: number | undefined;
    // oxlint-disable-next-line eslint/no-unmodified-loop-condition -- set when close() settles
    while (!closed) {
      const left = deadline - Date.now();
      if (left <= 0) break;
      if (inflight.size > 0) {
        idleSince = undefined;
        await Promise.race([closing, within(Promise.allSettled(inflight), left)]);
        continue;
      }
      // Nothing running: BullMQ is fetching, starting a job or recording a result.
      idleSince ??= Date.now();
      if (Date.now() - idleSince >= FINALIZE_GRACE) break;
      await within(closing, Math.min(POLL_MS, left));
    }
    disconnect();
    if (closed) return;
    const cut = inflight.size;
    if (cut > 0) {
      this.logger(config).warn(
        `worker for "${worker.name}" still had ${cut} active job(s) after ${timeout}ms; closing anyway. ` +
          'They stay active until another worker finds them stalled and retries them',
      );
      // A cut handler that finishes lets BullMQ carry on closing; drop the connections
      // again then, so nothing it touches stays open. No timer: it doesn't hold the process.
      void Promise.allSettled(inflight).then(disconnect);
    } else {
      this.logger(config).warn(
        `worker for "${worker.name}" did not finish closing (Redis unreachable?); dropping its connections`,
      );
    }
  }

  private async closeAll(): Promise<void> {
    await this.beforeApplicationShutdown();
    const state = this.state;
    await Promise.all([
      ...[...state.queues.keys()].map((name) => this.dropQueue(name)),
      ...[...state.flows.values()].map(async ({ component, disconnect }) => {
        await within(component.close(), CLOSE_GRACE);
        disconnect();
      }),
    ]);
  }
}

const MAX_TIMER_MS = 2 ** 31 - 1;
/** How long a close or a result write may take before shutdown moves on. */
const CLOSE_GRACE = 2000;
/** How long BullMQ may go without a running handler before shutdown assumes Redis is down. */
const FINALIZE_GRACE = 2000;
const POLL_MS = 100;
const MAX_DEFER_MS = 30_000;
const PUT_BACK_MARK = 'bunavel: put back since ';
const PUT_BACK_END = 'bunavel: put-back window closed';

/** Constructs a BullMQ component with the config's backend factory, if it has one. */
function construct<T>(
  config: ResolvedQueueConfig,
  plain: () => T,
  custom: (factory: BackendFactory) => unknown,
): T {
  // The custom backend's classes differ only in their backend type parameter.
  return config.backendFactory ? (custom(config.backendFactory as BackendFactory) as T) : plain();
}

/** Wraps a processor so its calls in progress are in `inflight`. */
function track(
  inflight: Set<Promise<unknown>>,
  fn: (...args: Args) => Promise<unknown>,
): (...args: Args) => Promise<unknown> {
  // Three declared parameters: BullMQ only creates and passes the abort signal to a processor
  // whose length is at least 3. worker.cancelJob() and cancelAllJobs() abort it (close() doesn't).
  return (job, token, signal) => {
    const call = fn(job, token, signal);
    inflight.add(call);
    const done = () => inflight.delete(call);
    call.then(done, done);
    return call;
  };
}

/**
 * When the job's current put-back window started, from its log: undefined if none is open
 * (including an empty log), null if the log can't be read.
 */
async function putBackSince(queue: Queue, job: Job): Promise<number | undefined | null> {
  let logs: string[];
  try {
    ({ logs } = await queue.getJobLogs(job.id!, 0, -1, true));
  } catch {
    return null;
  }
  let since: number | undefined;
  for (const line of logs) {
    if (line.startsWith(PUT_BACK_MARK))
      since ??= Number.parseInt(line.slice(PUT_BACK_MARK.length), 10);
    else if (line === PUT_BACK_END) since = undefined;
  }
  return since !== undefined && Number.isFinite(since) ? since : undefined;
}

/**
 * The waits of the put-backs that fit in `maxWait` (each about the time waited so far, from
 * `delay` up to 30 s), computing at most `upTo` of them.
 */
function putBackSchedule(maxWait: number, delay: number, upTo: number): number[] {
  const waits: number[] = [];
  let waited = 0;
  while (waited < maxWait && waits.length < upTo) {
    const wait = Math.max(1, Math.min(Math.max(delay, waited), MAX_DEFER_MS, maxWait - waited));
    waits.push(wait);
    waited += wait;
  }
  return waits;
}

/** Started before without a failed attempt for each start: put back (or stalled) before. */
function wasPutBack(job: Job): boolean {
  return job.attemptsStarted - 1 > job.attemptsMade;
}

/** A job that was put back has reached a handler: close its window. */
async function endPutBack(job: Job): Promise<void> {
  if (wasPutBack(job)) await job.log(PUT_BACK_END).catch(() => {});
}

function formatMs(ms: number): string {
  if (!Number.isFinite(ms)) return 'ever';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 120_000) return `${Math.round(ms / 1000)}s`;
  return `${Math.round(ms / 60_000)}min`;
}

/** Run a handler on its long-lived instance, or on a new one in a scope of its own. */
async function invoke(target: Target, key: string | symbol, args: Args): Promise<unknown> {
  if (target.instance) {
    const fn = (target.instance as Record<string | symbol, unknown>)[key] as (
      ...a: Args
    ) => unknown;
    return fn.apply(target.instance, args);
  }
  // One scope per job: REQUEST / JOB_REF is the job, and the scope ends when it settles.
  const scope = new RequestScope(args[0]);
  try {
    const instance = target.mod.resolve(target.cls as never, scope) as Record<
      string | symbol,
      unknown
    >;
    const fn = instance[key] as (...a: Args) => unknown;
    return await fn.apply(instance, args);
  } finally {
    await scope.end();
  }
}

async function validate(job: Job, queue: string, jobs: JobSchemas): Promise<void> {
  const result = await jobs[job.name]!['~standard'].validate(job.data);
  if (result.issues)
    throw new UnrecoverableError(
      `Invalid data for job "${job.name}" (id ${job.id}) on queue "${queue}": ${formatIssues(result.issues)}`,
    );
  job.data = result.value;
}

function formatIssues(issues: ReadonlyArray<StandardSchemaV1.Issue>): string {
  return issues
    .map((issue) => {
      const path = (issue.path ?? [])
        .map((p) => String(typeof p === 'object' ? p.key : p))
        .join('.');
      return path ? `${path}: ${issue.message}` : issue.message;
    })
    .join('; ');
}

/** Whether a stored job scheduler already has these settings (`immediately` isn't stored). */
function sameScheduler(
  stored: JobSchedulerJson | undefined,
  repeat: { pattern?: string; every?: number; tz?: string; limit?: number },
  template: { name: string; data: unknown; opts: unknown },
): boolean {
  if (!stored) return false;
  return (
    stored.pattern === repeat.pattern &&
    stored.every === repeat.every &&
    stored.tz === repeat.tz &&
    stored.limit === repeat.limit &&
    stored.name === template.name &&
    stable(stored.template?.data) === stable(template.data) &&
    stable(stored.template?.opts) === stable(template.opts)
  );
}

/** JSON with sorted keys, so key order doesn't count as a change. */
function stable(value: unknown): string {
  return (
    JSON.stringify(value, (_key, v: unknown) =>
      v && typeof v === 'object' && !Array.isArray(v)
        ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)))
        : v,
    ) ?? 'undefined'
  );
}

/** Resolves true if `promise` settles within `ms`, else false. Never rejects; clears its timer. */
async function within(promise: Promise<unknown>, ms: number): Promise<boolean> {
  const settled = promise.then(
    () => true,
    () => true,
  );
  if (!(ms > 0 && ms <= MAX_TIMER_MS)) return ms > MAX_TIMER_MS ? settled : false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), ms);
  });
  try {
    return await Promise.race([settled, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  if (!(ms > 0 && ms <= MAX_TIMER_MS)) return promise;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out after ${ms}ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}
