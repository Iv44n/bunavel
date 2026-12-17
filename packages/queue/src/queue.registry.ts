import { carryContext } from './utils/job-context.util';
import {
  frameworkLogger,
  instrumentationOf,
  isThenable,
  runDetached,
} from '@bunavel/core/internal';
import type { QueueOptions, Worker } from 'bullmq';
import { FlowProducer, Queue } from './utils/peers';
import { inject, ModuleRef } from '@bunavel/core';
import { DEFAULT_CLIENTS, openConnection } from './connection';
import type { QueueHost } from './interfaces/queue-host.interface';
import type { QueueLogger } from './interfaces/queue-logger.interface';
import type { QueueEntry } from './interfaces/queue-runtime.interface';
import type { RegisterQueueOptions } from './interfaces/register-queue-options.interface';
import type { ResolvedQueueConfig } from './interfaces/resolved-queue-config.interface';
import { QueueState, states } from './queue-state';
import { CLOSE_GRACE, consoleLogger } from './queue.constants';
import { discoverAndStart } from './queue.explorer';
import type { QueueClient, QueueComponent, QueueConnectionOptions } from './queue.types';
import { prune } from './scheduler';
import { drain } from './shutdown';
import { construct } from './utils/construct.util';
import { withTimeout } from './utils/with-timeout.util';
import { within } from './utils/within.util';

/**
 * Owns every Queue, Worker, QueueEvents and FlowProducer QueueModule creates, and their
 * connections. `register()` starts processors, listeners and schedulers; it runs at bootstrap
 * unless `manualRegistration` is set.
 */
export class QueueRegistry {
  private readonly moduleRef = inject(ModuleRef);
  /** The app's LoggerModule, else the console. */
  private readonly appLogger = frameworkLogger(
    () => instrumentationOf(this.moduleRef),
    'bunavel:queue',
    consoleLogger,
  );
  private readonly state: QueueState;
  private readonly host: QueueHost;

  constructor() {
    const container = this.moduleRef.container;
    let state = states.get(container);

    if (!state) states.set(container, (state = new QueueState()));

    this.state = state;
    this.host = {
      moduleRef: this.moduleRef,
      state,
      configs: () => this.configs(),
      config: (key, where) => this.config(key, where),
      logger: (config) => this.logger(config),
      connect: (config, component, client) => this.connect(config, component, client),
      createQueue: (options, config) => this.createQueue(options, config),
      dropQueue: (name) => this.dropQueue(name),
      safely: (config, where, fn) => this.safely(config, where, fn),
    };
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

    // Detached: workers and their connections keep the async context they start in.
    return (state.registering ??= runDetached(() => discoverAndStart(this.host)).catch(
      async (error: unknown) => {
        state.registering = undefined;
        throw error;
      },
    ));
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

    return prune(this.host, this.config(configKey, 'QueueRegistry.pruneSchedulers()'));
  }

  async onApplicationBootstrap(): Promise<void> {
    for (const config of this.configs()) if (config.manualRegistration) return;

    await this.register();
  }

  /** Workers finish their active jobs (up to `shutdownTimeout`), while connections are open. */
  beforeApplicationShutdown(): Promise<void> {
    return (this.state.draining ??= drain(this.host));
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
      // Registered by several modules: one Queue, if the registrations agree.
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
    // Jobs carry the trace context and request id of the code that adds them.
    carryContext(queue, () => instrumentationOf(this.moduleRef));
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
    return config?.logger ?? this.state.configs.get('default')?.logger ?? this.appLogger;
  }

  private connect(config: ResolvedQueueConfig, component: QueueComponent, client?: QueueClient) {
    if (config.backendFactory) return { connection: config.connection, close: () => {} };

    return openConnection(
      client ?? config.client ?? DEFAULT_CLIENTS[component],
      config.connection as QueueConnectionOptions,
      component,
    );
  }

  private safely(config: ResolvedQueueConfig, where: string, fn: () => unknown): void {
    try {
      const out = fn();

      // Any thenable: run once (a lazy one) and its rejection logged.
      if (isThenable(out)) {
        Promise.resolve(out).catch((error: unknown) =>
          this.logger(config).error(`${where} failed`, error),
        );
      }
    } catch (error) {
      this.logger(config).error(`${where} failed`, error);
    }
  }

  // ---- shutdown ----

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
