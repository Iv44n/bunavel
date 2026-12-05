import { RedisClient, type RedisOptions as BunRedisOptions } from 'bun';
import { createBunRedisClient, type IRedisClient } from 'bullmq';
import IORedis, { type RedisOptions as IORedisOptions } from 'ioredis';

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

/**
 * The default driver per component, from the probes in the README ("Redis clients"), on
 * BullMQ 6.7.12 and Bun 1.4.5. Bun's client is used where it passed:
 * - Queue, FlowProducer: Bun. A connection dropped while one starts can reject a command
 *   ("Connection closed"); it never hangs.
 * - Worker: ioredis. A Bun-client worker whose connection drops while it starts up hangs for
 *   good (running, never fetching), reproduced with plain BullMQ.
 * - QueueEvents: ioredis. Bun rejects the pending XREAD on a drop; BullMQ then waits 5 s and
 *   resumes from `$` when it has seen no event yet, losing the events in between.
 */
export const DEFAULT_CLIENTS: Record<QueueComponent, QueueClient> = {
  queue: 'bun',
  flow: 'bun',
  worker: 'ioredis',
  events: 'ioredis',
};

export interface OpenedConnection {
  readonly client: QueueClient;
  /** A client instance, or (QueueEvents on ioredis) options BullMQ builds its own client from. */
  readonly connection: IRedisClient | IORedis | (IORedisOptions & { url: string });
  /** Close the connection. Call after closing the BullMQ component that uses it. */
  close(): void;
}

export function normalizeConnection(
  connection: string | QueueConnectionOptions | undefined,
): QueueConnectionOptions {
  if (connection === undefined) return {};
  if (typeof connection === 'string') return { url: connection };
  return connection;
}

function defaultUrl(): string {
  return process.env.REDIS_URL || process.env.VALKEY_URL || 'redis://localhost:6379';
}

/**
 * A connection for one BullMQ component. Every component gets its own: BullMQ never closes a
 * client it was handed, so the owner (QueueModule) closes it after the component.
 *
 * QueueEvents is the exception to "handed a client": given one, BullMQ keeps it idle and
 * blocks on a duplicate (two connections). So on ioredis it gets options and builds (and
 * closes) its own client, and on Bun it gets an adapter that never connects, which BullMQ
 * only duplicates. Either way it holds one connection.
 */
export function openConnection(
  client: QueueClient,
  options: QueueConnectionOptions,
  component: QueueComponent,
): OpenedConnection {
  const { url = defaultUrl(), ioredis, ...bunOptions } = options;
  if (client === 'bun') {
    // Extra keys (e.g. a stray idleTimeout from JS) are dropped by Bun; idleTimeout is forced off.
    const raw = new RedisClient(url, { ...bunOptions, idleTimeout: 0 });
    const adapter = createBunRedisClient(raw, { lazyConnect: component === 'events' });
    return { client, connection: adapter, close: () => adapter.disconnect() };
  }
  const tls = bunOptions.tls;
  const redisOptions: IORedisOptions = {
    ...(bunOptions.connectionTimeout !== undefined
      ? { connectTimeout: bunOptions.connectionTimeout }
      : {}),
    ...(tls ? { tls: tls === true ? {} : (tls as IORedisOptions['tls']) } : {}),
    // Workers and QueueEvents block and must retry forever (BullMQ requires null for workers).
    // Producers keep ioredis's default (20), so a request fails instead of hanging.
    ...(component === 'worker' || component === 'events' ? { maxRetriesPerRequest: null } : {}),
    ...ioredis,
  };
  if (component === 'events') return { client, connection: { url, ...redisOptions }, close() {} };
  const redis = new IORedis(url, redisOptions);
  // BullMQ reports connection errors through the component's 'error' event; without a listener
  // of its own, ioredis would also print "Unhandled error event" (e.g. after close).
  redis.on('error', () => {});
  return { client, connection: redis, close: () => redis.disconnect() };
}
