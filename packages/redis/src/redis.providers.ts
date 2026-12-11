import { RedisClient } from 'bun';
import type { RedisOptions } from './interfaces/redis-options.interface';
import type { Redis } from './redis.constants';
import { checkHealthTimeout } from './utils/check-health-timeout';
import { withTimeout } from './utils/with-timeout';

/** healthTimeout per client, set by connect() and read by its connection manager. */
export const healthTimeouts = new WeakMap<object, number>();

/** Subscriber-connection factory per client, set by connect() when the base sets idleTimeout. */
export const subscriberFactories = new WeakMap<object, () => RedisClient>();

export async function connect(options: RedisOptions): Promise<Redis> {
  const { url, name, verifyConnection = true, healthTimeout = 5000, ...clientOptions } = options;

  checkHealthTimeout(healthTimeout);
  const client = new RedisClient(url, clientOptions) as Redis;

  healthTimeouts.set(client, healthTimeout);

  // duplicate() would copy idleTimeout, and Bun never reconnects after it fires, so a quiet
  // pub/sub channel would drop and lose messages. Subscribers get a client without it.
  if (clientOptions.idleTimeout)
    subscriberFactories.set(
      client,
      () => new RedisClient(url, { ...clientOptions, idleTimeout: 0 }),
    );

  if (verifyConnection) {
    try {
      await withTimeout(client.ping(), healthTimeout);
    } catch (error) {
      client.close();
      throw new Error(
        `RedisModule: could not connect${name ? ` (${name})` : ''}: ${(error as Error).message}`,
        { cause: error },
      );
    }
  }

  return client;
}
