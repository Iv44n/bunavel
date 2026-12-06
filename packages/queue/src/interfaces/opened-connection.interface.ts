import type { IRedisClient } from 'bullmq';
import type { default as IORedis, RedisOptions as IORedisOptions } from 'ioredis';
import type { QueueClient } from '../queue.types';

export interface OpenedConnection {
  readonly client: QueueClient;
  /** A client instance, or (QueueEvents on ioredis) options BullMQ builds its own client from. */
  readonly connection: IRedisClient | IORedis | (IORedisOptions & { url: string });
  /** Close the connection. Call after closing the BullMQ component that uses it. */
  close(): void;
}
