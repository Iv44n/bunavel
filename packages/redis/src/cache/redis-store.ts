import type { CacheStore } from '../interfaces/cache-store.interface';
import type { Redis } from '../redis.constants';
import { assertTtl } from '../utils/assert-ttl';

export class RedisStore implements CacheStore {
  constructor(private readonly client: Redis) {}

  get(key: string) {
    return this.client.get(key);
  }
  async set(key: string, value: string, ttlSeconds: number) {
    assertTtl(ttlSeconds, 'RedisStore.set');

    // PX (milliseconds) so fractional TTLs work; EX only accepts whole seconds.
    if (ttlSeconds > 0)
      await this.client.set(key, value, 'PX', Math.max(1, Math.ceil(ttlSeconds * 1000)));
    else await this.client.set(key, value);
  }
  async del(key: string) {
    return (await this.client.del(key)) > 0;
  }
  has(key: string) {
    return this.client.exists(key);
  }
}
