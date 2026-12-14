import { Module, type DynamicModule } from 'bunavel';
import { CacheModule, RedisModule } from 'bunavel/redis';
import { CatsModule } from './cats/cats.module';

export interface AppOptions {
  /** Cache in this Redis server; without it the cache lives in process memory. */
  redisUrl?: string;
  /** Prepended to every cache key, so apps sharing a Redis stay apart. */
  cachePrefix?: string;
}

@Module({})
export class AppModule {
  static forRoot({ redisUrl, cachePrefix = 'sample-26:' }: AppOptions = {}): DynamicModule {
    // No module-wide ttl: CatsService passes its own (30 s) to every wrap().
    const cache = redisUrl
      ? [
          RedisModule.forRoot(redisUrl),
          CacheModule.forRoot({ store: 'redis', prefix: cachePrefix }),
        ]
      : [CacheModule.forRoot({ prefix: cachePrefix, maxEntries: 10_000 })];

    return { module: AppModule, imports: [...cache, CatsModule] };
  }
}
