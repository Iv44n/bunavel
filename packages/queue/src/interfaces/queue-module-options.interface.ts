import type { BackendFactory, DefaultJobOptions, IQueueBackend } from 'bullmq';
import type { QueueClient, QueueConnectionOptions } from '../queue.types';
import type { QueueLogger } from './queue-logger.interface';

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
