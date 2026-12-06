import type { RedisOptions as BunRedisOptions } from 'bun';
import type { Job } from 'bullmq';
import type { RedisOptions as IORedisOptions } from 'ioredis';
import type { QueueDefinition } from './interfaces/queue-definition.interface';
import type { JOB_STATES } from './queue.constants';

/**
 * Which Redis driver a BullMQ component talks through.
 * - `'bun'`: Bun's native `RedisClient`, through BullMQ's `createBunRedisClient` adapter.
 * - `'ioredis'`: ioredis, BullMQ's original driver.
 */
export type QueueClient = 'bun' | 'ioredis';

/** The kinds of BullMQ component that open connections. */
export type QueueComponent = 'queue' | 'worker' | 'events' | 'flow';

/**
 * RedisModule-style connection options: a URL plus Bun's client options. `idleTimeout` is
 * left out: BullMQ keeps connections open and blocks on them (BZPOPMIN, XREAD), and Bun
 * never reconnects after an idle timeout fires.
 */
export type QueueConnectionOptions = Omit<BunRedisOptions, 'idleTimeout'> & {
  /** Defaults to REDIS_URL / VALKEY_URL / redis://localhost:6379 (Bun's defaults). */
  url?: string;
  /** Extra options for ioredis connections (workers and QueueEvents by default). */
  ioredis?: IORedisOptions;
};

export type QueueRef = string | QueueDefinition;

export type JobState = (typeof JOB_STATES)[number];

/** A cron pattern (5 or 6 fields, BullMQ's cron-parser), `{ pattern }`, or `{ every: ms }`. */
export type ScheduleSpec = string | { pattern: string } | { every: number };

export type Args = [job: Job, token?: string, signal?: AbortSignal];
