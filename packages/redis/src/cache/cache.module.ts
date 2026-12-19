import { Module, type DynamicModule } from '@bunavel/core';
import type { CacheOptions } from '../interfaces/cache-options.interface';
import { HTTP_CACHE_OPTIONS } from '../redis.constants';
import { assertTtl } from '../utils/assert-ttl';
import { CacheInterceptor } from './cache.interceptor';
import { cacheProviders } from './cache.providers';
import { Cache } from './cache.service';

@Module({})
export class CacheModule {
  static forRoot(options: CacheOptions = {}): DynamicModule {
    const { ttl = 0, prefix = '' } = options;

    assertTtl(ttl, 'CacheModule.forRoot');

    return {
      module: CacheModule,
      global: true,
      providers: cacheProviders(options, ttl, prefix),
      exports: [Cache, HTTP_CACHE_OPTIONS, CacheInterceptor],
    };
  }
}
