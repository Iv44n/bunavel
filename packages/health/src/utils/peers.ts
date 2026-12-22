import type { Token } from '@bunavel/core';
import type { RedisClient, SQL } from 'bun';
import { missing } from './missing-peer';

/*
 * @bunavel/sql, /redis, /storage, /queue, /outbox, /schedule, /drizzle and /microservices are optional peers: imported
 * only by the indicator that needs one, the first time it runs. The shapes below are what the
 * indicators use of them, so this package typechecks (its sources ship as .ts) without
 * them installed. The specifiers stay literal so `bun build` still bundles a peer the app
 * has installed; `@ts-ignore` covers the case where it isn't (`@ts-expect-error` would
 * fail where it is).
 */

/** What `s3Check` lists: a `Bun.S3Client`, or any storage `Disk`. */
export interface ListableBucket {
  list(input?: { maxKeys?: number }): Promise<unknown>;
}

export interface QueueLike {
  readonly name: string;
  isPaused(): Promise<boolean>;
}

export interface WorkerLike {
  isRunning(): boolean;
  isPaused(): boolean;
  readonly closing: Promise<void> | undefined;
  getBackend(): { hasQueueMetaField(field: string): Promise<boolean> };
}

export interface QueueRegistryLike {
  queues(): QueueLike[];
  getQueue(name: string): QueueLike | undefined;
  getWorker(name: string): WorkerLike | undefined;
}

export async function loadSql(): Promise<{ SqlModule: { token(name?: string): Token<SQL> } }> {
  try {
    // @ts-ignore optional peer, may not be installed
    return await import('@bunavel/sql');
  } catch (error) {
    throw missing('@bunavel/sql', 'SqlModule', error);
  }
}

export async function loadRedis(): Promise<{
  RedisModule: { token(name?: string): Token<RedisClient> };
}> {
  try {
    // @ts-ignore optional peer, may not be installed
    return await import('@bunavel/redis');
  } catch (error) {
    throw missing('@bunavel/redis', 'RedisModule', error);
  }
}

export async function loadStorage(): Promise<{
  Storage: Token<{ disk(name?: string): ListableBucket }>;
}> {
  try {
    // @ts-ignore optional peer, may not be installed
    return await import('@bunavel/storage');
  } catch (error) {
    throw missing('@bunavel/storage', 'StorageModule', error);
  }
}

/** What `outboxCheck` reads: `Outbox.stats()`. */
export interface OutboxLike {
  stats(): Promise<{
    pending: number;
    ready: number;
    inFlight: number;
    dead: number;
    oldestPendingAgeMs: number | null;
    lagMs: number;
  }>;
}

export async function loadOutbox(): Promise<{ Outbox: Token<OutboxLike> }> {
  try {
    // @ts-ignore optional peer, may not be installed
    return await import('@bunavel/outbox');
  } catch (error) {
    throw missing('@bunavel/outbox', 'OutboxModule', error);
  }
}

export interface ScheduledJobLike {
  readonly name: string;
  readonly kind: 'cron' | 'interval' | 'timeout';
  readonly active: boolean;
  readonly runs: number;
  readonly startedAt: Date | undefined;
  readonly lastRun: Date | undefined;
  readonly lastRunFailed: boolean;
}

export interface SchedulerRegistryLike {
  list(): ScheduledJobLike[];
}

export async function loadSchedule(): Promise<{
  SchedulerRegistry: Token<SchedulerRegistryLike>;
}> {
  try {
    // @ts-ignore optional peer, may not be installed
    return await import('@bunavel/schedule');
  } catch (error) {
    throw missing('@bunavel/schedule', 'ScheduleModule', error);
  }
}

export async function loadQueue(): Promise<{ QueueRegistry: Token<QueueRegistryLike> }> {
  try {
    // `as string`: TypeScript doesn't follow it into a package that may be missing its own
    // peers (bun check would type-check them); Bun still bundles the literal.
    return await import('@bunavel/queue' as string);
  } catch (error) {
    throw missing('@bunavel/queue', 'QueueModule', error, ['bullmq', 'ioredis']);
  }
}

/** What `drizzleCheck` uses of a DrizzleModule database: its manager's `ping()`. */
export interface DrizzleManagerLike {
  ping(signal?: AbortSignal): Promise<void>;
}

export async function loadDrizzle(): Promise<{
  getConnectionManagerToken(name?: string): Token<DrizzleManagerLike>;
}> {
  try {
    // `as string`: TypeScript doesn't follow it into @bunavel/drizzle, which types drizzle-orm.
    return await import('@bunavel/drizzle' as string);
  } catch (error) {
    throw missing('@bunavel/drizzle', 'DrizzleModule', error);
  }
}

/** What `microserviceCheck` uses of a `ClientProxy`. */
export interface MicroserviceClientLike {
  connect(): Promise<void>;
  close(): Promise<void>;
}

export async function loadMicroservices(): Promise<{
  ClientsModule: { token(name: string): Token<MicroserviceClientLike> };
  createClient(options: { transport?: string; options?: object }): MicroserviceClientLike;
}> {
  try {
    // @ts-ignore optional peer, may not be installed
    return await import('@bunavel/microservices');
  } catch (error) {
    throw missing('@bunavel/microservices', 'ClientsModule', error);
  }
}
