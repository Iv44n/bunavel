import type { BackendFactory, DefaultJobOptions, IQueueBackend } from 'bullmq';
import {
  InjectionToken,
  Module,
  type DynamicModule,
  type ModuleImport,
  type Token,
} from '@bunavel/core';
import { normalizeConnection, type QueueClient, type QueueConnectionOptions } from './connection';
import { checkQueueName, flowProducerToken, queueToken, type QueueDefinition } from './definition';
import {
  QueueRegistry,
  type QueueLogger,
  type RegisterQueueOptions,
  type ResolvedQueueConfig,
} from './registry';
import { QueueStatus } from './status';

interface QueueModuleBaseOptions {
  /** Name this config (Nest's `forRoot(key, ...)`); queues pick it with `registerQueue({ configKey })`. */
  configKey?: string;
  /** Redis key prefix. Default `'bull'` (BullMQ's). */
  prefix?: string;
  /** Default options for jobs added to every queue of this config. */
  defaultJobOptions?: DefaultJobOptions;
  /** Wait for each queue's connection at boot, so a bad URL fails startup. Default true. */
  verifyConnection?: boolean;
  /** Max ms for that boot-time check. Default 5000; 0 or Infinity waits forever. */
  healthTimeout?: number;
  /**
   * Max ms a worker waits for its active jobs on shutdown before closing anyway. Default
   * 30_000; Infinity waits forever. Jobs cut off stay active until another worker finds them
   * stalled and retries them.
   */
  shutdownTimeout?: number;
  /**
   * Don't start processors, listeners and schedulers at bootstrap; call
   * `inject(QueueRegistry).register()` when ready (Nest's `manualRegistration`). Set on any
   * config, it applies to the whole app.
   */
  manualRegistration?: boolean;
  logger?: QueueLogger;
  /** The internal queue that runs `@Scheduled` methods. */
  scheduler?: {
    /**
     * Default `'bunavel-scheduled'`. Apps that share a Redis and a prefix need different
     * names: an app's schedulers live on this queue, and its worker takes every tick on it.
     */
    queue?: string;
    /** Scheduled methods that may run at once in each process. Default 10. */
    concurrency?: number;
    /**
     * Remove job schedulers no `@Scheduled` method declares, at every boot. Default false:
     * during a rolling deploy, old and new instances would remove each other's. Call
     * `QueueRegistry.pruneSchedulers()` after a deploy instead.
     */
    prune?: boolean;
  };
  /**
   * Jobs this process can't run: a job name with no handler (or not in the queue's
   * schemas), or a scheduler tick for a method it lacks. Usually another version of the app
   * shares the queue during a deploy, so such a job is put back, delayed, for another
   * worker, until `maxWait` ms after its first put-back; then it fails. Delays double from
   * `delay` ms up to 30 s. Put-backs don't count as attempts. Default
   * `{ maxWait: 600_000, delay: 1000 }` (10 minutes): set `maxWait` above your longest
   * deploy. `maxWait: 0` fails such jobs at once. Invalid data for a known job always
   * fails at once.
   */
  unknownJobs?: { maxWait?: number; delay?: number };
}

export interface RedisQueueModuleOptions extends QueueModuleBaseOptions {
  /** A URL, or RedisModule-style options. Default: REDIS_URL / VALKEY_URL / localhost. */
  connection?: string | QueueConnectionOptions;
  /**
   * Redis driver for every component of this config. Default: Bun's client for queues and
   * flow producers, ioredis for workers and QueueEvents (README: "Redis clients").
   */
  client?: QueueClient;
  backendFactory?: undefined;
}

/** A custom BullMQ backend (e.g. `createPostgresBackend`); `connection` goes to it as is. */
export interface BackendQueueModuleOptions<C> extends QueueModuleBaseOptions {
  backendFactory: BackendFactory<IQueueBackend, C>;
  connection: C;
  client?: undefined;
}

export type QueueModuleOptions<C = unknown> =
  | RedisQueueModuleOptions
  | BackendQueueModuleOptions<C>;

export interface QueueModuleAsyncOptions {
  /** Fixed here, not in the factory: tokens are built before it runs. */
  configKey?: string;
  /** Modules whose exports the factory needs (Nest's forRootAsync convention). */
  imports?: ModuleImport[];
  inject?: Token[];
  useFactory: (
    ...deps: never[]
  ) => Omit<QueueModuleOptions, 'configKey'> | Promise<Omit<QueueModuleOptions, 'configKey'>>;
}

export interface RegisterFlowProducerOptions {
  name: string;
  configKey?: string;
  prefix?: string;
  client?: QueueClient;
}

const configTokens = new Map<string, InjectionToken<ResolvedQueueConfig>>();

/** @internal Token of a resolved forRoot() config. */
export function configToken(key = 'default'): InjectionToken<ResolvedQueueConfig> {
  let token = configTokens.get(key);
  if (!token)
    configTokens.set(key, (token = new InjectionToken(`QueueModule.forRoot() config "${key}"`)));
  return token;
}

function checkMs(name: string, value: unknown): void {
  if (typeof value !== 'number' || Number.isNaN(value) || value < 0)
    throw new Error(`QueueModule: ${name} must be a number of ms >= 0, got ${String(value)}`);
}

function resolveConfig(key: string, options: QueueModuleOptions): ResolvedQueueConfig {
  const {
    prefix = 'bull',
    defaultJobOptions,
    verifyConnection = true,
    healthTimeout = 5000,
    shutdownTimeout = 30_000,
    manualRegistration = false,
    logger,
    scheduler = {},
    unknownJobs = {},
  } = options;
  checkMs('healthTimeout', healthTimeout);
  checkMs('shutdownTimeout', shutdownTimeout);
  const queue = scheduler.queue ?? 'bunavel-scheduled';
  checkQueueName(queue, 'QueueModule: scheduler.queue');
  const concurrency = scheduler.concurrency ?? 10;
  if (!Number.isInteger(concurrency) || concurrency < 1)
    throw new Error(
      `QueueModule: scheduler.concurrency must be a positive integer, got ${String(concurrency)}`,
    );
  const prune = scheduler.prune ?? false;
  if (typeof prune !== 'boolean')
    throw new Error(`QueueModule: scheduler.prune must be a boolean, got ${String(prune)}`);
  const maxWait = unknownJobs.maxWait ?? 600_000;
  checkMs('unknownJobs.maxWait', maxWait);
  const delay = unknownJobs.delay ?? 1000;
  checkMs('unknownJobs.delay', delay);
  const custom = options.backendFactory !== undefined;
  if (!custom && options.client !== undefined && !['bun', 'ioredis'].includes(options.client))
    throw new Error(
      `QueueModule: client must be 'bun' or 'ioredis', got ${String(options.client)}`,
    );
  return Object.freeze({
    key,
    prefix,
    defaultJobOptions,
    connection: custom
      ? options.connection
      : normalizeConnection(options.connection as RedisQueueModuleOptions['connection']),
    client: custom ? undefined : options.client,
    backendFactory: options.backendFactory as BackendFactory<IQueueBackend, unknown> | undefined,
    verifyConnection,
    healthTimeout,
    shutdownTimeout,
    manualRegistration,
    logger,
    scheduler: Object.freeze({ queue, concurrency, prune }),
    unknownJobs: Object.freeze({ maxWait, delay }),
  });
}

/**
 * BullMQ queues, workers and job schedulers, as in `@nestjs/bullmq`:
 *
 *   QueueModule.forRoot({ connection: process.env.REDIS_URL }),
 *   QueueModule.registerQueue(AudioQueue),
 *
 * Global: `QueueRegistry` and `QueueStatus` are injectable everywhere.
 */
@Module({})
export class QueueModule {
  static forRoot<C = unknown>(options: QueueModuleOptions<C> | string = {}): DynamicModule {
    const opts: QueueModuleOptions =
      typeof options === 'string' ? { connection: options } : (options as QueueModuleOptions);
    const key = opts.configKey ?? 'default';
    // Validated now, so a bad option fails where forRoot() is called.
    const config = resolveConfig(key, opts);
    return QueueModule.root(key, {
      inject: [QueueRegistry],
      useFactory: (registry: QueueRegistry) => registry.addConfig(config),
    });
  }

  static forRootAsync(options: QueueModuleAsyncOptions): DynamicModule {
    const key = options.configKey ?? 'default';
    const factory = options.useFactory as (
      ...deps: unknown[]
    ) => QueueModuleOptions | Promise<QueueModuleOptions>;
    const module = QueueModule.root(key, {
      inject: [QueueRegistry, ...(options.inject ?? [])],
      useFactory: async (registry: QueueRegistry, ...deps: unknown[]) =>
        registry.addConfig(resolveConfig(key, await factory(...deps))),
    });
    return { ...module, imports: options.imports };
  }

  private static root(
    key: string,
    factory: {
      inject: Token[];
      useFactory: (...deps: never[]) => ResolvedQueueConfig | Promise<ResolvedQueueConfig>;
    },
  ): DynamicModule {
    const token = configToken(key);
    return {
      module: QueueModule,
      global: true,
      providers: [QueueRegistry, QueueStatus, { provide: token, ...factory }],
      exports: [QueueRegistry, QueueStatus, token],
    };
  }

  /**
   * Register queues, injectable with `inject(queueToken(name))` in the importing module.
   * Pass a `defineQueue()` definition for typed jobs, or `{ name, ...options }`. Registering
   * the same queue from several modules shares one Queue.
   */
  static registerQueue(...queues: Array<RegisterQueueOptions | QueueDefinition>): DynamicModule {
    if (queues.length === 0) throw new Error('QueueModule.registerQueue(): no queue given');
    const providers = queues.map((q) => {
      checkQueueName(q.name, 'QueueModule.registerQueue()');
      const options = q as RegisterQueueOptions;
      return {
        provide: queueToken(q.name),
        inject: [configToken(options.configKey), QueueRegistry],
        useFactory: (config: ResolvedQueueConfig, registry: QueueRegistry) =>
          registry.createQueue(options, config),
      };
    });
    return {
      module: QueueModule,
      providers,
      exports: providers.map((p) => p.provide),
    };
  }

  /** Register BullMQ flow producers, injectable with `inject(flowProducerToken(name))`. */
  static registerFlowProducer(...producers: RegisterFlowProducerOptions[]): DynamicModule {
    if (producers.length === 0)
      throw new Error('QueueModule.registerFlowProducer(): no flow producer given');
    const providers = producers.map((p) => {
      if (typeof p.name !== 'string' || p.name === '')
        throw new TypeError('QueueModule.registerFlowProducer(): name must be a non-empty string');
      return {
        provide: flowProducerToken(p.name),
        inject: [configToken(p.configKey), QueueRegistry],
        useFactory: (config: ResolvedQueueConfig, registry: QueueRegistry) =>
          registry.createFlowProducer(p.name, config, p),
      };
    });
    return {
      module: QueueModule,
      providers,
      exports: providers.map((p) => p.provide),
    };
  }
}
