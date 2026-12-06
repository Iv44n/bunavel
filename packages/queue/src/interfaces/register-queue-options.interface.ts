import type { DefaultJobOptions, QueueOptions } from 'bullmq';
import type { QueueClient } from '../queue.types';
import type { JobSchemas } from './queue-definition.interface';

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
