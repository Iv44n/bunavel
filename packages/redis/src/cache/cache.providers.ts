import type { Provider, Token } from '@bunavel/core';
import type { CacheOptions } from '../interfaces/cache-options.interface';
import { HTTP_CACHE_OPTIONS, type Redis } from '../redis.constants';
import { RedisModule } from '../redis.module';
import { resolveHttpCacheOptions } from '../utils/resolve-http-cache-options';
import { CacheInterceptor } from './cache.interceptor';
import { Cache } from './cache.service';
import { MemoryStore } from './memory-store';
import { RedisStore } from './redis-store';

/** CacheModule's providers: the Cache on the chosen store, and the route cache. */
export function cacheProviders(options: CacheOptions, ttl: number, prefix: string): Provider[] {
  return [
    cacheProvider(options, ttl, prefix),
    { provide: HTTP_CACHE_OPTIONS, useValue: resolveHttpCacheOptions(options.http) },
    CacheInterceptor,
  ];
}

function cacheProvider(options: CacheOptions, ttl: number, prefix: string): Provider {
  const store = options.store;

  if (typeof store === 'object')
    return { provide: Cache, useFactory: () => new Cache(store, ttl, prefix) };

  if (store === 'redis') {
    return {
      provide: Cache,
      inject: [RedisModule.token(options.redis)] as Token[],
      useFactory: (client: Redis) => new Cache(new RedisStore(client), ttl, prefix),
    };
  }

  return {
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
}
