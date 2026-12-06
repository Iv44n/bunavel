import type { WorkerOptions } from 'bullmq';
import type { QueueClient } from '../queue.types';

/** BullMQ worker options, minus what QueueModule sets (connection, prefix, autorun). */
export type ProcessorOptions = Omit<WorkerOptions, 'connection' | 'prefix' | 'autorun'> & {
  /** Driver for this worker's connections. Default: the config's `client`, else `'ioredis'`. */
  client?: QueueClient;
};
