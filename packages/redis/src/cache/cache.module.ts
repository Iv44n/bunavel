import { Module, type DynamicModule } from '@bunavel/core';
import type { Token } from '@bunavel/core';
import type { CacheOptions } from '../interfaces/cache-options.interface';
import type { Redis } from '../redis.constants';
import { RedisModule } from '../redis.module';
import { assertTtl } from '../utils/assert-ttl';
import { Cache } from './cache.service';
import { MemoryStore } from './memory-store';
import { RedisStore } from './redis-store';

@Module({})
export class CacheModule {
  static forRoot(options: CacheOptions = {}): DynamicModule {
    const { store = 'memory', ttl = 0, prefix = '' } = options;

    assertTtl(ttl, 'CacheModule.forRoot');
    const provider =
      store === 'redis'
        ? {
            provide: Cache,
            inject: [RedisModule.token(options.redis)] as Token[],
            useFactory: (client: Redis) => new Cache(new RedisStore(client), ttl, prefix),
          }
        : {
            provide: Cache,
            useFactory: () =>
              new Cache(
                new MemoryStore({
                  maxEntries: options.maxEntries,
                  sweepIntervalMs: options.sweepIntervalMs,
                }),
                ttl,
                prefix,
              ),
          };

    return { module: CacheModule, global: true, providers: [provider], exports: [Cache] };
  }
}
