import type { BackendFactory, IQueueBackend } from 'bullmq';
import type {
  QueueModuleOptions,
  RedisQueueModuleOptions,
} from '../interfaces/queue-module-options.interface';
import type { ResolvedQueueConfig } from '../interfaces/resolved-queue-config.interface';
import { checkMs } from './check-ms.util';
import { checkQueueName } from './check-queue-name.util';
import { normalizeConnection } from './normalize-connection.util';

export function resolveConfig(key: string, options: QueueModuleOptions): ResolvedQueueConfig {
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
