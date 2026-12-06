import type { QueueEventsOptions } from 'bullmq';
import type { QueueClient } from '../queue.types';

export type QueueEventsListenerOptions = Omit<
  QueueEventsOptions,
  'connection' | 'prefix' | 'autorun'
> & {
  /** Driver for the events connection. Default: the config's `client`, else `'ioredis'`. */
  client?: QueueClient;
  /** Config to use when the queue isn't registered here (it is inherited when it is). */
  configKey?: string;
  /** Key prefix when the queue isn't registered here. */
  prefix?: string;
};
