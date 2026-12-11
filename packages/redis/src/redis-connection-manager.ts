import type { RedisHealth } from './interfaces/redis-health.interface';
import type { Redis } from './redis.constants';
import { healthTimeouts } from './redis.providers';
import { checkHealthTimeout } from './utils/check-health-timeout';
import { withTimeout } from './utils/with-timeout';

/** Closes the client on shutdown and exposes a health check. One per connection. */
export class RedisConnectionManager {
  constructor(
    readonly name: string,
    private readonly client: Redis,
    private readonly healthTimeout = healthTimeouts.get(client) ?? 5000,
  ) {
    checkHealthTimeout(healthTimeout);
  }

  async check(): Promise<RedisHealth> {
    const start = performance.now();

    try {
      await withTimeout(this.client.ping(), this.healthTimeout);

      return { name: this.name, status: 'up', latencyMs: +(performance.now() - start).toFixed(2) };
    } catch (error) {
      return { name: this.name, status: 'down', error: (error as Error).message };
    }
  }

  onApplicationShutdown() {
    this.client.close();
  }
}
