import { Module, type DynamicModule, type Token } from '@bunavel/core';
import type { QueueDefinition } from './interfaces/queue-definition.interface';
import type { QueueModuleAsyncOptions } from './interfaces/queue-module-async-options.interface';
import type { QueueModuleOptions } from './interfaces/queue-module-options.interface';
import type { RegisterFlowProducerOptions } from './interfaces/register-flow-producer-options.interface';
import type { RegisterQueueOptions } from './interfaces/register-queue-options.interface';
import type { ResolvedQueueConfig } from './interfaces/resolved-queue-config.interface';
import { QueueStatus } from './queue-status';
import { createFlowProducerProviders, createQueueProviders } from './queue.providers';
import { QueueRegistry } from './queue.registry';
import { configToken } from './utils/config-token.util';
import { resolveConfig } from './utils/resolve-config.util';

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
    const providers = createQueueProviders(queues);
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
    const providers = createFlowProducerProviders(producers);
    return {
      module: QueueModule,
      providers,
      exports: providers.map((p) => p.provide),
    };
  }
}
