import { RedisClient } from 'bun';
import type { RedisOptions as IORedisOptions } from 'ioredis';
import { createBunRedisClient, IORedis } from './utils/peers';
import type { OpenedConnection } from './interfaces/opened-connection.interface';
import type { QueueClient, QueueComponent, QueueConnectionOptions } from './queue.types';
import { defaultUrl } from './utils/default-url.util';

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
